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
  combinedCharges,
  spentOf,
  threadUsageOf,
} from "../usage.ts";
import { readJson, treeHash } from "../../../_lib/gate.ts";
import { type ChildRun } from "../child/session.ts";
import {
  launchStorage,
  listOf,
  type Prepared,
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
  recheckAll,
  recheckOf,
  rerunByProof,
  suppressionOf,
} from "./rechecks.ts";
import { together } from "../pool.ts";
import { reviewProofs } from "../proof.ts";
import {
  checkAssessment,
  requestsVerification,
  revisionOf,
  verificationKeys,
  tokenFor,
  type Report,
  type Stage,
} from "./evidence.ts";
import {
  previousMatches,
  panelContext,
  appendReview,
  pendingProblem,
} from "./decisions.ts";
import {
  firstByKey,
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
  if (previousMatches(value, keys)) return value;
  const judged = value.map(objectOf);
  const shaped = judged.every(
    (judgment) =>
      typeof judgment?.key === "string" && STATES.includes(judgment.state),
  );
  if (!shaped) return PREVIOUS_UNSHAPED;
  const named = judged.map((judgment) => judgment?.key);
  const names = new Set(named);
  const missing = keys.filter((key) => !names.has(key));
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
}

const runReview = async (
  provider: Provider,
  run: ChildRun,
  { keys, lines, launchPath, phase }: ReviewCall,
): Promise<Review | string> => {
  const unshaped =
    keys === null
      ? FINDINGS_SHAPE
      : `${FINDINGS_SHAPE}, and whose previous array judges each earlier key exactly once as fixed, open, or withdrawn`;
  const { reply: first } = await runChild(provider, run, launchPath, phase);
  if (typeof first === "string") return first;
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
    },
    launchPath,
    phase,
  );
  if (typeof again === "string")
    return `${unshaped}; asked once more, ${again}`;
  const answered = reviewOf(provider, again, keys, lines);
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
}: Review & { treatments: Treated[] }) => ({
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
      detail: `The worktree's HEAD was ${head} before review and ${after} after review.`,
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
          detail: `The working tree was ${tree} before review and ${after} after ${what}.`,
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
  const byKey = firstByKey(rerun);
  const judged = [];
  const rechecked = [];
  for (const entry of required) {
    const result = byKey.get(entry.key);
    if (!result || result.state === "unrunnable") judged.push(entry);
    else rechecked.push({ ...entry, state: result.state });
  }
  const repair = required.length ? repairAnswering(stored, last?.round) : null;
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
  if (check) onReady?.(prepared, tree, check);
  const independent = await runReview(
    provider,
    {
      ...common,
      ...prompts.independent,
      evidenceDirs: files?.dirs,
    },
    {
      phase: { action: "review", round, side: "independent" },
      keys: prompts.keys,
      lines: prompts.lines,
      launchPath,
    },
  );
  const moved = headMoved();
  if (moved)
    return stop(moved, {
      reviews: typeof independent === "string" ? {} : { independent },
    });
  if (typeof independent === "string")
    return stop(
      {
        reason: "review-failed",
        detail: `The independent review gave no readable result: ${independent}`,
      },
      { reviews: {} },
    );
  if (!separateReviewer(independent.session_id, implemented)) {
    return stop({
      reason: "review-failed",
      detail: "Independent review requires a separate session.",
    });
  }
  const hasFindings = independent.findings.length > 0 || previous.length > 0;
  const changedAfter =
    treeChanged("review") ??
    (hasFindings ? issueChange(launch, worktree) : null);
  if (changedAfter !== null)
    return stop(changedAfter, { reviews: { independent } });

  const measure = (finding: Finding) =>
    treat(run, tree, launch.base, lines, finding, scope);
  const [treatments, carried] = await Promise.all([
    Promise.all(independent.findings.map(measure)),
    Promise.all(
      previous.map(async (report) => {
        const recheck = byKey.get(report.key);
        const check = await measure(report.finding);
        return { ...report, check, recheck };
      }),
    ),
  ]);
  const reviews = { independent: { ...independent, treatments } };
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
    ...independent.findings.map((finding, i) => ({
      key: findingKey(round, "independent", i),
      side: "independent" as const,
      finding,
      check: treatments[i],
      origin: "new" as const,
    })),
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
    independent: recordOf(reviews.independent),
  };
  const stages: Stage[] = [];
  const directory = cases.length ? createTempDir("launch-evaluation-") : null;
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
    if (!directory) return panel;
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
      const batch = initial ? reports.filter(selected) : reports;
      const input = {
        phase,
        tree,
        base: launch.base,
        issue: issueText,
        lines: prompts.lines,
        scope: panel.scope,
        waivers,
        verified: independent.verified,
        original: initial?.cases.filter(selected),
        confirmations,
        cases: batch.map((report) => ({
          ...report,
          token: tokenFor(context, phase, report),
        })),
      };
      const { schema, defaults } = evaluationContract(input);
      const prepared = prepareEvaluation(
        directory,
        context,
        round,
        stages.length,
        { ...input, previous: independent.previous },
      );
      const prompt = evaluationPrompt(prepared.reference);
      const ask = async (retry?: {
        error: unknown;
        resume: string;
      }): Promise<Stage["evaluations"]> => {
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
          evidenceDirs: [directory],
        };
        const { reply: result } = await runChild(provider, run, launchPath, {
          action: "review",
          round,
        });
        if (typeof result === "string") throw Error(result);
        try {
          const answers = prepared.answers(result.structured_output, defaults);
          checkAssessment(
            answers,
            { phase, cases: batch },
            context,
            lines,
            waivers,
            confirmations,
          );
          const review = reviews.independent;
          Object.assign(
            review,
            combinedCharges(provider, review, spentOf(provider, result)),
          );
          source.independent.usage = review.usage;
          return answers;
        } catch (error) {
          if (
            retry ||
            !nonEmpty(result.session_id) ||
            nonEmpty(objectOf(result.structured_output)?.read_error)
          )
            throw error;
          return ask({ error, resume: result.session_id });
        }
      };
      const evaluations = await ask().catch((error) => {
        prepared.verify();
        const stale =
          headMoved() ??
          treeChanged("assessment") ??
          issueChange(launch, worktree);
        if (stale) throw Error(stale.detail);
        throw error;
      });
      const stage: Stage = { phase, cases: reports, evaluations };
      if (initial && batch.length !== reports.length) {
        const fresh = new Map(evaluations.map((v) => [v.key, v]));
        stage.evaluations = reports.map(
          (item, i) => fresh.get(item.key) ?? initial.evaluations[i],
        );
      }
      stages.push(stage);
      return stage;
    };
    const stage = await assess(cases);
    const requests = stage.evaluations
      .keys()
      .filter((i) => requestsVerification(stage.evaluations[i]))
      .toArray();
    if (!requests.length) return panel;
    const revised = [...cases];
    await together(
      requests.map(async (i) => {
        const item = cases[i];
        const { correction, fault } = revisionOf(stage, i);
        const finding = {
          ...item.finding,
          proof: correction ?? item.finding.proof,
        };
        if (proofUnaccepted(finding.proof) || finding.proof.kind === "none")
          throw Error("Invalid proof revision for " + item.key);
        const revisedProof =
          correction && !isDeepStrictEqual(correction, item.finding.proof);
        const [check, tested] = await Promise.all([
          revisedProof ? measure(finding) : item.check,
          fault ? run(tree, proofOf(finding.proof), fault) : null,
        ]);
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
        revised[i] = {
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
    if (directory) removeTempDir(directory);
  }
};
