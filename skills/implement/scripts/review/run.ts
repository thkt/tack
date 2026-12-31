import {
  reviewProblem,
  repairAnswering,
  reviewStatus,
  separateReviewer,
} from "./history.ts";
import { createTempDir, removeTempDir } from "../../../_lib/sweep-temp-dirs.ts";
import { correctionPrompt, prepareEvaluation } from "./evaluation.ts";
import { isDeepStrictEqual } from "node:util";
import {
  acceptedDraft,
  currentHandoff,
  reviewTree,
} from "../verification/independent.ts";
import {
  type Phase,
  baselineOf,
  combinedCharges,
  NO_USAGE,
  type Usage,
  spentOf,
  sinceBaseline,
  threadUsageOf,
} from "../usage.ts";
import { readJson, treeHash } from "../../../_lib/gate.ts";
import { type ChildRun } from "../child/session.ts";
import {
  launchStorage,
  listOf,
  type Prepared,
  SIDES,
  type Side,
  type WorktreeCall,
  writeLaunch,
} from "../launch/state.ts";
import { nonEmpty, objectOf } from "../../../_lib/repository.ts";
import { notDoneOf, worktreeStateOf, headOf } from "../launch/commit.ts";
import {
  type Problem,
  type Result,
  guide,
  verifyChange,
  resumeWith,
  retryRead,
  stopped,
  captureUnavailable,
  unverifiedCheck,
} from "../launch/recovery.ts";
import { type Provider } from "../child/provider.ts";
import {
  evaluationPrompt,
  evaluationContract,
  notAcceptedPrompt,
  reviewPrompts,
  STATES,
} from "../prompts.ts";
import { checkForTree } from "../check.ts";
import { type ReviewCapture, captureStateOf } from "../capture/capture.ts";
import { type Found, scopeOf } from "./scope.ts";
import {
  type Finding,
  findingsOf,
  proofOf,
  proofUnaccepted,
  treat,
  type Treated,
} from "./treatments.ts";
import {
  type Recheck,
  recheckAll,
  recheckOf,
  rerunByProof,
  suppressionOf,
} from "./rechecks.ts";
import { together } from "../pool.ts";
import { reviewProofs } from "../proof.ts";
import {
  faultWithoutProof,
  checkAssessment,
  competing,
  requestOf,
  revisionOf,
  verificationKeys,
  tokenFor,
  type Report,
  type Stage,
  type Pair,
} from "./evidence.ts";
import {
  previousMatches,
  panelContext,
  appendReview,
  pendingProblem,
} from "./decisions.ts";
import {
  trackedFrom,
  reviewReferences,
  needsReview,
  effective,
  findingKey,
} from "./findings.ts";
import {
  type Implemented,
  CHILD_TIMEOUT_MS,
  childAt,
  providers,
  runChild,
} from "../child/run.ts";
import { agreedTextOf, issueChange } from "../launch/issue.ts";

interface Review {
  findings: Finding[];
  previous: Record<string, unknown>[];
  verified: unknown;
  session_id: unknown;
  cost_usd?: unknown;
  usage?: unknown;
  duration_ms: unknown;
}

interface TreatedReview extends Review {
  treatments: Treated[];
}

type Unaccepted = { unaccepted: string };

const quoted = (values: readonly unknown[]): string =>
  values.map((value) => `\`${String(value)}\``).join(", ");

const repeatedIn = (values: readonly unknown[]) => {
  const seen = new Set<unknown>();
  const repeated = new Set<unknown>();
  for (const value of values) (seen.has(value) ? repeated : seen).add(value);
  return [...repeated];
};

const PREVIOUS_UNSHAPED =
  "`previous` must be an array whose every element has a string `key` and a `state` of fixed, open, or withdrawn.";

const previousOf = (
  value: unknown,
  keys: readonly string[],
): Record<string, unknown>[] | string => {
  if (!Array.isArray(value)) return PREVIOUS_UNSHAPED;
  const judged = value.map(objectOf);
  const named = judged.map((judgment) => judgment?.key);
  const shaped = judged.every(
    (judgment) =>
      typeof judgment?.key === "string" && STATES.includes(judgment.state),
  );
  if (!shaped) return PREVIOUS_UNSHAPED;
  const names = new Set(named);
  const missing = keys.filter((key) => !names.has(key));
  if (previousMatches(judged as Record<string, unknown>[], keys))
    return judged as Record<string, unknown>[];
  const unknown = [...names.difference(new Set(keys))];
  const repeated = repeatedIn(named);
  const parts: string[] = [];
  if (missing.length) parts.push(`it misses ${quoted(missing)}`);
  if (unknown.length)
    parts.push(
      `it names ${quoted(unknown)}, which the earlier round did not report`,
    );
  if (repeated.length)
    parts.push(`it judges ${quoted(repeated)} more than once`);
  return `\`previous\` must judge each earlier key exactly once, but ${parts.length > 0 ? parts.join(", and ") : "it does not"}.`;
};

const reviewOf = (
  provider: Provider,
  reply: Record<string, unknown>,
  keys: readonly string[] | null,
  lines: Record<number, string>,
): Review | Unaccepted => {
  const output = objectOf(reply.structured_output);
  if (!output) return { unaccepted: "Missing structured_output." };
  const findings = findingsOf(output.findings, lines);
  if ("unaccepted" in findings) return findings;
  const previous = keys === null ? [] : previousOf(output.previous, keys);
  if (typeof previous === "string") return { unaccepted: previous };
  return {
    findings,
    previous,
    verified: output.verified,
    session_id: reply.session_id,
    ...spentOf(provider, reply),
    duration_ms: reply.duration_ms,
  };
};

const FINDINGS_SHAPE =
  "its structured_output is not an object whose findings array has, in every element, a valid quote_id, and a proof whose kind is none, test, or ast-grep with the path, content, and rule that kind asks for";

interface ReviewCall {
  phase: Phase;
  keys: readonly string[] | null;
  lines: Record<number, string>;
  launchPath: string;
  baseline: Usage;
}

const runReview = async (
  provider: Provider,
  run: ChildRun,
  { keys, lines, launchPath, baseline, phase }: ReviewCall,
): Promise<Review | string> => {
  const unshaped =
    keys === null
      ? FINDINGS_SHAPE
      : `${FINDINGS_SHAPE}, and whose previous array judges each earlier key exactly once as fixed, open, or withdrawn`;
  const { reply: firstReply } = await runChild(
    provider,
    run,
    launchPath,
    phase,
  );
  if (typeof firstReply === "string") return firstReply;
  const first = sinceBaseline(provider, firstReply, baseline);
  const review = reviewOf(provider, first, keys, lines);
  if (!("unaccepted" in review)) return review;
  if (!nonEmpty(first.session_id))
    return `${unshaped}, and the JSON has no session_id to ask again in.`;
  const { reply: again } = await runChild(
    provider,
    {
      ...run,
      role: "again",
      prompt: notAcceptedPrompt(review.unaccepted),
      resume: first.session_id,
      fork: undefined,
    },
    launchPath,
    phase,
  );
  if (typeof again === "string")
    return `${unshaped}; asked once more, ${again}`;
  const answered = reviewOf(
    provider,
    sinceBaseline(provider, again, baseline),
    keys,
    lines,
  );
  if ("unaccepted" in answered)
    return `${unshaped}, also after asking once more. ${answered.unaccepted}`;
  return answered;
};

function reviewFiles(
  { child, gate, launch }: Implemented,
  tree: string,
  shot: ReviewCapture | null,
) {
  const adapter = providers[child.provider];
  if ("reviewFiles" in adapter)
    return adapter.reviewFiles(gate.root, launch.base, tree, shot);
}

const recordOf = ({
  session_id,
  findings,
  treatments,
  previous,
  verified,
  usage,
}: TreatedReview) => ({
  session_id,
  findings,
  treatments,
  previous,
  verified,
  usage,
});

export const review = async (
  call: WorktreeCall,
  onReady?: (prepared: Prepared, tree: string, command: string[]) => void,
): Promise<Result> => {
  const { worktree, model, effort } = call;
  const stop = stopped.bind(null, "review");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const {
    gate,
    launchPath,
    stored,
    launch,
    implemented,
    child: { provider },
  } = prepared;
  const candidate = worktreeStateOf(worktree, stored, launch);
  if (!candidate.done && !candidate.dirty && !candidate.restackOnto)
    return stop(notDoneOf(worktree, candidate));
  const head = headOf(gate.root);
  const unreadable = {
    reason: "worktree-unreadable",
    next: retryRead,
    detail: `Cannot read HEAD of ${worktree}.`,
  };
  if (!head) return stop(unreadable);
  const headMoved = (): Problem | null => {
    const after = headOf(gate.root);
    if (!after) return unreadable;
    if (head === after) return null;
    return {
      reason: "head-moved",
      next: guide("ask", "head-changed"),
      detail: `The worktree's HEAD was ${head} before the reviews and ${after} after them.`,
    };
  };
  const { tree, problem: conflict } = reviewTree(prepared, implemented);
  if (tree === null)
    return stop(
      captureUnavailable(`The working tree of ${worktree} has no tree id.`),
    );
  if (conflict) return stop(conflict);
  const check = checkForTree(prepared, tree, "review", candidate.done);
  if (check && "reason" in check) return stop(check);
  const treeChanged = (what: string): Problem | null => {
    const after = treeHash(gate.root);
    return after === tree
      ? null
      : {
          reason: "tree-changed",
          next: verifyChange(worktree),
          detail: `The working tree was ${tree} before the reviews and ${after} after ${what}.`,
        };
  };
  const state = captureStateOf(prepared, tree);
  if (state.decision === "execute")
    return stop({
      reason: "not-captured",
      next: resumeWith(worktree),
      detail: `Capture ${tree} before review.`,
    });
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);
  const earlier = listOf(stored, "reviews");
  const round = earlier.length + 1;
  const {
    history,
    current: last,
    latest,
    pending: pendingBefore,
    repairing,
  } = reviewStatus(stored, launch.issue_digest);
  const required = last?.required ?? [];
  const blocked =
    reviewProblem(gate.root, stored) ??
    (last?.tree === tree && !last.unverified.length && !repairing
      ? pendingProblem(pendingBefore, last)
      : null);
  if (blocked) return stop(blocked);
  const previous = latest ? trackedFrom(latest, launch.issue_digest) : [];
  if (
    required.length > 0 ||
    needsReview(last) ||
    ((last?.panel || previous.length) && last?.tree !== tree)
  ) {
    const suppressed = suppressionOf(gate.root, last?.tree, tree);
    if (suppressed !== null) return stop(suppressed);
  }
  let found: Promise<Found> | null = null;
  const scope = () => (found ??= scopeOf(gate.root, launch.base, tree));
  const run = reviewProofs(gate.root);
  const rerun = await recheckAll(
    run,
    tree,
    rerunByProof(required, last?.issue_digest !== launch.issue_digest),
    scope,
  );
  const stale =
    (earlier.length ? issueChange(launch, worktree) : null) ??
    headMoved() ??
    treeChanged("the proofs ran again");
  if (stale) return stop(stale, { rechecks: rerun });
  if (!currentHandoff(prepared, "integration", "checks"))
    return stop(unverifiedCheck("Verification changed before review."));
  const settled = rerun.filter((recheck) => recheck.state !== "unrunnable");
  const settledByKey = Map.groupBy<unknown, Recheck>(
    settled,
    (result) => result.key,
  );
  const judged = required.filter((entry) => !settledByKey.has(entry.key));
  const repair = required.length ? repairAnswering(stored, last?.round) : null;
  const requiredByKey = Map.groupBy(required, (entry) => entry.key);
  const rechecked = settled.map(({ key, state }) => ({
    ...requiredByKey.get(key)?.[0],
    state,
  }));
  const shot = state.decision === "reused" ? state : null;
  using files = reviewFiles(prepared, tree, shot);
  if (files && "error" in files)
    return stop({ ...unreadable, detail: files.error });
  const original =
    objectOf(stored.integration)?.action === "implement"
      ? undefined
      : acceptedDraft(stored)?.tree;
  const prompts = reviewPrompts(launch, issueText, {
    sources: {
      ...files,
      capture: shot,
      testDiff: original && `${original} ${tree}`,
    },
    pending: pendingBefore,
    judged,
    rechecked,
    reply: nonEmpty(repair?.reply) ? repair.reply : null,
  });
  const common = {
    model,
    effort,
    cwd: worktree,
    timeoutMs: CHILD_TIMEOUT_MS,
  };
  const lines = Object.values(prompts.lines);
  const runSide = (side: Side) =>
    runReview(
      provider,
      {
        ...common,
        ...prompts[side],
        evidenceDirs: files?.dirs,
        ...(side === "self" && { resume: implemented, fork: true }),
      },
      {
        phase: { action: "review", round, side },
        keys: prompts.keys,
        lines: prompts.lines,
        launchPath,
        baseline: side === "self" ? baselineOf(stored, implemented) : NO_USAGE,
      },
    );
  if (check) onReady?.(prepared, tree, check);
  const [self, independent] = await Promise.all([
    runSide("self"),
    runSide("independent"),
  ]);
  const moved = headMoved();
  if (moved || typeof self === "string" || typeof independent === "string") {
    const results = Object.entries({ self, independent });
    const readable = Object.fromEntries(
      results.filter(([, result]) => typeof result !== "string"),
    );
    if (moved) return stop(moved, { reviews: readable });
    const failures = results.flatMap(([side, why]) =>
      typeof why === "string"
        ? [`The ${side} review gave no readable result: ${why}`]
        : [],
    );
    return stop(
      { reason: "review-failed", detail: failures.join(" ") },
      { reviews: readable },
    );
  }
  if (!separateReviewer(independent.session_id, implemented, self.session_id)) {
    return stop({
      reason: "review-failed",
      detail: "Independent review requires a separate session.",
    });
  }
  const hasFindings =
    self.findings.length > 0 ||
    independent.findings.length > 0 ||
    previous.length > 0;
  const changedAfter =
    treeChanged("them") ?? (hasFindings ? issueChange(launch, worktree) : null);
  if (changedAfter !== null)
    return stop(changedAfter, { reviews: { self, independent } });

  const measure = (finding: Finding) =>
    treat(run, tree, launch.base, lines, finding, scope);
  const withTreatments = async (review: Review): Promise<TreatedReview> => ({
    ...review,
    treatments: await Promise.all(review.findings.map(measure)),
  });
  const [mine, other, carried] = await Promise.all([
    withTreatments(self),
    withTreatments(independent),
    Promise.all(
      previous.map(async (report) => {
        const recheck = rerun.find((item) => item.key === report.key);
        const check = await measure(report.finding);
        return { ...report, check, recheck };
      }),
    ),
  ]);
  const reviews = { self: mine, independent: other };
  const { monitored = [], assess: activeCases = [] } = Object.groupBy(
    carried,
    (item) =>
      item.origin === "watch" &&
      item.passed &&
      item.check.current?.verdict === "passes"
        ? "monitored"
        : "assess",
  );
  const cases: Report[] = [
    ...activeCases,
    ...SIDES.flatMap((side) =>
      reviews[side].findings.map((finding, i) => ({
        key: findingKey(round, side, i),
        side,
        finding,
        check: reviews[side].treatments[i],
        origin: "new" as const,
      })),
    ),
  ];
  if (hasFindings) {
    const changedByProofs =
      headMoved() ??
      treeChanged("the proofs ran") ??
      issueChange(launch, worktree);
    if (changedByProofs !== null) return stop(changedByProofs, { reviews });
  }
  const source = {
    round,
    tree,
    ...(state.decision === "reused" ? { capture: state.n } : {}),
    issue_digest: launch.issue_digest,
    agreement_generation: stored.agreement_generation,
    at: new Date().toISOString(),
    self: recordOf(mine),
    independent: recordOf(other),
  };
  const stages: Stage[] = [];
  const directories = new Map<string, string>();
  const assessCases = async () => {
    const context = panelContext(gate.root, stored, source);
    const changed = cases.length ? await scope() : null;
    const panel = {
      version: 2 as const,
      context,
      lines,
      stages,
      monitored,
      scope:
        changed && "scope" in changed
          ? Object.fromEntries(changed.scope)
          : changed,
    };
    if (!cases.length) return panel;
    const { waivers, confirmations: allConfirmations } = reviewReferences(
      history,
      launch.issue_digest,
    );
    const confirmations = allConfirmations.filter((ref) =>
      cases.some((report) => report.key === ref.key),
    );
    const assess = async (
      reports: Report[],
      initial?: Stage,
    ): Promise<Stage> => {
      const phase: Stage["phase"] = initial ? "verification" : "initial";
      const keys = initial && verificationKeys(initial);
      const selected = (item: Report) => !keys || keys.has(item.key);
      const batch = reports.filter(selected);
      const input = {
        phase,
        tree,
        base: launch.base,
        issue: issueText,
        lines: prompts.lines,
        scope: panel.scope,
        waivers,
        verified: [mine.verified, other.verified],
        original: initial?.cases.filter(selected),
        confirmations,
        cases: batch.map((report) => ({
          ...report,
          token: tokenFor(context, phase, report),
        })),
      };
      const { schema, defaults } = evaluationContract(input);
      const votes: Pair = { self: [], independent: [] };
      const stage: Stage = { phase, cases: reports, votes };
      const evaluators = SIDES.map((side) => {
        const dir = directories.getOrInsertComputed(side, () =>
          createTempDir("launch-evaluation-"),
        );
        const prepared = prepareEvaluation(
          dir,
          side,
          context,
          round,
          stages.length,
          { ...input, previous: reviews[side].previous },
        );
        const validate = (output: unknown) => {
          const answers = prepared.answers(output, defaults);
          checkAssessment(
            side,
            answers,
            { phase, cases: batch },
            context,
            lines,
            waivers,
            confirmations,
          );
          votes[side] = answers;
          if (initial && batch.length !== reports.length) {
            const fresh = new Map(answers.map((v) => [v.key, v]));
            votes[side] = reports.map(
              (item, i) => fresh.get(item.key) ?? initial.votes[side][i],
            );
          }
        };
        let session: string | undefined;
        const prompt = evaluationPrompt(side, prepared.reference);
        const ask = async (retry?: {
          error: unknown;
          resume: string;
        }): Promise<void> => {
          if (retry) {
            prepared.verify();
            const stale =
              headMoved() ??
              treeChanged("evaluation correction") ??
              issueChange(launch, worktree);
            if (stale) throw Error(stale.detail);
          }
          const run = {
            ...common,
            prompt: retry
              ? correctionPrompt(retry.error, prepared.reference)
              : prompt,
            role: retry ? "evaluation-retry" : "evaluation",
            resume: retry?.resume,
            schema,
            evidenceDirs: [dir],
          };
          const { reply: result } = await runChild(provider, run, launchPath, {
            action: "review",
            round,
            side,
          });
          if (typeof result === "string") throw Error(side + ": " + result);
          const resume =
            !retry && nonEmpty(result.session_id)
              ? result.session_id
              : undefined;
          try {
            validate(result.structured_output);
          } catch (error) {
            if (
              !resume ||
              nonEmpty(objectOf(result.structured_output)?.read_error)
            )
              throw error;
            return ask({ error, resume });
          }
          session = resume;
          const review = reviews[side];
          Object.assign(
            review,
            combinedCharges(provider, review, spentOf(provider, result)),
          );
          source[side].usage = review.usage;
        };
        return {
          ask,
          verify: prepared.verify,
          correct: () => {
            const error = faultWithoutProof(side, stage);
            if (!error) return [];
            return [
              session
                ? ask({ error, resume: session })
                : Promise.reject(Error(error)),
            ];
          },
        };
      });
      const evaluate = async () => {
        let tasks = evaluators.map(({ ask }) => ask());
        while (tasks.length) {
          const results = await Promise.allSettled(tasks);
          const failures = results.filter(
            (result) => result.status === "rejected",
          );
          if (failures.length) return failures;
          tasks = evaluators.flatMap((evaluator) => evaluator.correct());
        }
        return [];
      };
      const failures = await evaluate();
      for (const evaluator of evaluators) evaluator.verify();
      if (failures.length) {
        const stale =
          headMoved() ??
          treeChanged("assessment") ??
          issueChange(launch, worktree);
        if (stale) throw Error(stale.detail);
        throw Error(failures.map((result) => String(result.reason)).join("\n"));
      }
      stages.push(stage);
      return stage;
    };
    const stage = await assess(cases);
    const revised = await together(
      cases.map(async (item, i) => {
        const trial = async ({
          correction,
          fault,
        }: ReturnType<typeof requestOf>) => {
          const finding = {
            ...item.finding,
            proof: correction ?? item.finding.proof,
          };
          if (proofUnaccepted(finding.proof) || finding.proof.kind === "none")
            throw Error("Invalid proof revision for " + item.key);
          const [check, tested] = await Promise.all([
            isDeepStrictEqual(finding.proof, item.finding.proof)
              ? item.check
              : measure(finding),
            fault ? run(tree, proofOf(finding.proof), fault) : null,
          ]);
          return { check, tested };
        };
        if (competing(stage.votes, i)) {
          const results = await Promise.all([
            trial(requestOf(stage, i, "self")),
            trial(requestOf(stage, i, "independent")),
          ]);
          (stage.trials ??= {})[item.key] = results;
        }
        const revision = revisionOf(stage, i);
        const { correction, fault } = revision;
        if (!correction && !fault) return item;
        const finding = {
          ...item.finding,
          proof: correction ?? item.finding.proof,
        };
        const { check, tested } =
          stage.trials?.[item.key]?.[0] ?? (await trial(revision));
        const revisedProof =
          correction && !isDeepStrictEqual(correction, item.finding.proof);
        const recheck =
          item.recheck && revisedProof && check.current
            ? await recheckOf(
                {
                  key: item.key,
                  proof: finding.proof,
                  base: check.base,
                  basis: check.treatment,
                  in_scope: check.in_scope,
                },
                check.current,
                scope,
              )
            : item.recheck;
        return {
          ...item,
          finding,
          check,
          recheck,
          ...(fault && tested
            ? { fault: { change: fault, result: tested } }
            : {}),
        };
      }),
    );
    if (revised.some((item, i) => item !== cases[i]))
      await assess(revised, stage);
    return panel;
  };
  try {
    const panel = hasFindings ? await assessCases() : undefined;
    const { saved, updated, problem } = appendReview(
      gate.root,
      stored,
      source,
      panel,
    );
    const stale =
      (hasFindings ? (headMoved() ?? treeChanged("assessment")) : null) ??
      issueChange(launch, worktree) ??
      problem;
    if (stale) return stop(stale, { reviews });
    const current = readJson(launchPath);
    const threads = threadUsageOf(current);
    if (
      JSON.stringify(current) !==
      JSON.stringify(launchStorage({ ...stored, ...threads }))
    )
      return stop({
        reason: "review-stale",
        detail: "Review history changed during assessment.",
      });
    writeLaunch(launchPath, { ...updated, ...threads });
    const active = effective(saved);
    return {
      action: "review",
      ok: true,
      round,
      tree,
      verdict: saved.verdict,
      required: active.required,
      ...(cases.length
        ? { evidence: saved.evidence, pending: active.pending }
        : {}),
      rechecks: saved.rechecks,
      reviews,
    };
  } catch (error) {
    return stop(
      { reason: "review-failed", detail: String(error) },
      { reviews, stages },
    );
  } finally {
    for (const dir of directories.values()) removeTempDir(dir);
  }
};
