import {
  convergenceStop,
  reviewProblem,
  unresolvedOf,
  decisionFields,
  repairAnswering,
  reviewStatus,
  currentReviewOf,
  separateReviewer,
} from "./review-history.ts";

import { stageTimingOf } from "./stage-timing.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { correctionPrompt, prepareEvaluation } from "./evaluation.ts";
import { unlinkSync, existsSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { checkDetailsOf, runnerOf } from "../../_lib/repository.ts";
import { integrateCopy } from "./integration.ts";
import {
  parallelTiming,
  parallelFields,
  parallelRun,
  resumeTree,
} from "./parallel.ts";
import {
  type Ask,
  type Checkout,
  comparisonCopies,
  currentHandoff,
  reviewTree,
  pendingVerification,
  reservedTests,
  verify,
} from "./verification.ts";
import { randomUUID } from "node:crypto";
import {
  type Phase,
  recordTurnUsage,
  baselineOf,
  usageOf,
  combinedCharges,
  NO_USAGE,
  type Usage,
  runProgress,
  runsOf,
  spentOf,
  recordedUsageOf,
  sinceBaseline,
  threadUsageOf,
} from "./usage.ts";
import { dirname, join } from "node:path";
import {
  git,
  LAUNCH_FILE,
  readJson,
  treeHash,
} from "../../_lib/gate_record.ts";
import { agyChild } from "./agy-child.ts";
import {
  type Outcome,
  type ChildRun,
  childResult,
  sessionReplyOf,
} from "./child.ts";
import { GIVE_REPLY, claudeChild } from "./claude-child.ts";
import { codexChild } from "./codex-child.ts";
import {
  passedIntegration,
  type Side,
  placeJson,
  sha256,
  appliedImplementation,
  fetchSubmodules,
  installDependencies,
  type DesignInspection,
  agreedIssueOf,
  ASSESSED,
  type ChildCall,
  hasPendingImplementation,
  chosenProviderOf,
  commitAll,
  commitOntoOf,
  implementedAt,
  gateAt,
  type WorktreeState,
  holding,
  implementStateOf,
  pendingWork,
  pendingImplementation,
  type SavedWork,
  type ResumedRound,
  type Launch,
  lastOf,
  listOf,
  nonEmpty,
  notDoneOf,
  notPrepared,
  objectOf,
  outputOf,
  parseObject,
  type Prepared,
  preparedAt,
  type Problem,
  type Provider,
  providerOf,
  recordedProviderOf,
  type Result,
  runQuiet,
  SIDES,
  guide,
  recoverWith,
  resumeWith,
  retryRead,
  retryCommit,
  stopped,
  uncommittedOf,
  type WorktreeCall,
  worktreeStateOf,
  writeLaunch,
  failedStep,
  captureUnavailable,
  unverifiedCheck,
} from "./launch-state.ts";
import {
  applyTrial,
  candidates,
  sealedTrial,
  type Trial,
} from "./improvements.ts";
import {
  available,
  checkPlan,
  implementationBlock,
  preflight,
} from "./preflight.ts";
import {
  reportSchema,
  legacyReportOf,
  type Report as WorkReport,
  publicationSchema,
  publicationPrompt,
  evaluationPrompt,
  evaluationSchema,
  capturedParagraph,
  captureFailedPrompt,
  continuePrompt,
  type IssueText,
  notAcceptedPrompt,
  checkFailedPrompt,
  commitMessageOf,
  promptFor,
  repairPrompt,
  reportOf,
  rereadPrompt,
  resumePrompt,
  REVIEW_TOOLS,
  reviewPrompts,
  ROLES,
  STATES,
} from "./prompts.ts";
import {
  checkCommandOf,
  checkFailure,
  checkTurn,
  failedCheckOf,
  passedCheckFor,
} from "./check.ts";
import { captureStateOf } from "./capture.ts";
import { type Found, scopeOf } from "./scope.ts";
import {
  citedTextOf,
  investigationsOf,
  requirementsOf,
} from "../../_lib/issue.ts";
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
import { together } from "./test-pool.ts";
import { reviewProofs } from "./proof.ts";
import {
  faultWithoutProof,
  checkAssessment,
  checkVotes,
  exchangeNeeded,
  needsProposalExchange,
  measurementNotes,
  revisionOf,
  tokenFor,
  type Report,
  type Stage,
  type Pair,
} from "./evidence.ts";
import {
  type Confirmation,
  previousMatches,
  tracked,
  confirmationsOf,
  waiversOf,
  panelContext,
  project,
  sealPanel,
  decisionHistory,
  needsReview,
  decisionProblem,
  effective,
  findingKey,
  pendingProblem,
} from "./decisions.ts";

const CHILD_TIMEOUT_MS = 3_600_000;

const agreedTextOf = (
  launch: Launch,
  worktree: string,
  purpose?: "start" | "inspect" | DesignInspection,
): IssueText | Problem => {
  const agreed = agreedIssueOf(launch, worktree, purpose);
  if (!("found" in agreed)) return agreed;
  const { title, body, comments } = agreed.found;
  if (typeof body !== "string")
    return {
      reason: "issue-unreadable",
      next: retryRead,
      detail: "Missing Issue body.",
    };
  if (purpose !== "start") return { title, body };
  if (!Array.isArray(comments))
    return {
      reason: "issue-unreadable",
      next: retryRead,
      detail: "Missing Issue comments.",
    };
  try {
    return {
      title,
      body,
      investigations: investigationsOf(title, body, comments),
    };
  } catch (error) {
    return {
      reason: "issue-unreadable",
      next: retryRead,
      detail: String(error),
    };
  }
};

const restack = (
  worktree: string,
  stored: Record<string, unknown>,
  launch: Launch,
): WorktreeState | Problem => {
  const read = () => worktreeStateOf(worktree, stored, launch);
  const state = read();
  if (state.done || !state.restackOnto) return state;
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return issueText;
  const reset = runQuiet(
    "git",
    ["reset", "--soft", state.restackOnto],
    worktree,
  );
  if (reset.status !== 0)
    return {
      reason: "commit-failed",
      next: retryCommit(worktree),
      detail: outputOf(reset),
    };
  if (runQuiet("git", ["diff", "--cached", "--quiet"], worktree).status === 0)
    return read();
  const committed = runQuiet(
    "git",
    ["commit", "-m", commitMessageOf(launch.issue, issueText.title)],
    worktree,
  );
  return committed.status === 0
    ? read()
    : {
        reason: "commit-failed",
        next: retryCommit(worktree),
        detail: outputOf(committed),
      };
};

type Settled =
  | { problem: null; tree: string; checks: Record<string, unknown> }
  | { problem: Problem; tree: string | null; checks: Record<string, unknown> };

const settleTurn = async (
  worktree: string,
  prepared: Prepared,
  title: string,
  action: "implement" | "integrate" | ResumedRound["action"],
): Promise<Settled> => {
  const { gate, stored, launch } = prepared;
  const tree = treeHash(gate.root);
  const changed = (): Problem => ({
    reason: "tree-changed",
    detail: "The working tree changed during settlement.",
    next: resumeWith(worktree),
  });
  const previous = failedCheckOf(stored);
  if (previous?.joined) {
    return {
      tree,
      checks: {},
      problem: failedStep(
        worktree,
        previous.log_tail,
        "check-failed",
        "resume",
      ),
    };
  }
  if (!tree) return { tree, checks: {}, problem: changed() };
  const check = await checkTurn(
    worktree,
    gate.root,
    stored,
    !!stored.trial,
    gate.dir,
    tree,
  );
  if (check?.outcome === "failed") check.action = action;
  const checks =
    check === null ? {} : { checks: [...listOf(stored, "checks"), check] };
  if (check?.changed)
    return { tree: treeHash(gate.root), checks, problem: changed() };
  const latest = check ?? previous;
  if (latest?.outcome === "failed")
    return {
      tree,
      checks,
      problem: checkFailure(
        worktree,
        latest,
        !latest.timed_out &&
          action !== "continue" &&
          check !== null &&
          checkCommandOf(worktree) !== null,
      ),
    };
  if (
    previous?.timed_out &&
    stored.verification &&
    (!currentHandoff(prepared, "integration", "checks") ||
      issueChange(launch, worktree) ||
      reviewTree(prepared, objectOf(stored.implement)?.session_id).problem)
  )
    return { tree, checks: {}, problem: changed() };
  const changes = uncommittedOf(worktree);
  const current = treeHash(gate.root);
  if (current !== tree) return { tree: current, checks, problem: changed() };
  if (typeof changes === "string" && changes !== "") {
    const problem = commitAll(
      worktree,
      commitOntoOf(stored, launch),
      commitMessageOf(launch.issue, title),
      tree,
    );
    if (problem) return { tree: treeHash(gate.root), checks, problem };
  }
  const state = restack(worktree, stored, launch);
  const after = treeHash(gate.root);
  if (after !== tree) return { tree: after, checks, problem: changed() };
  return {
    tree,
    checks,
    problem:
      "reason" in state
        ? state
        : notDoneOf(worktree, state, action !== "continue"),
  };
};

export const issueChange = (
  launch: Launch,
  worktree: string,
  purpose?: "inspect" | DesignInspection,
): Problem | null => {
  const agreed = agreedTextOf(launch, worktree, purpose);
  return "reason" in agreed ? agreed : null;
};

const alreadyImplemented = (worktree: string): string =>
  `The implementing session of ${worktree} has finished.`;

function workReply(reply: Record<string, unknown>) {
  const report = reportOf(reply.structured_output) ?? reportOf(reply.result);
  return report
    ? { reply: report.outside, report }
    : { reply: typeof reply.result === "string" ? reply.result : "" };
}

const shownOf = (
  provider: Provider,
  reply: Record<string, unknown>,
  work: { reply: string; report?: WorkReport },
) => ({
  result: work.report ? work.reply : reply.result,
  ...(work.report && { report: work.report }),
  ...spentOf(provider, reply),
  duration_ms: reply.duration_ms,
});

interface ImplementChild {
  outcome: Outcome;
  resumed: boolean;
  issueDigest: unknown;
  base: Record<string, unknown>;
  baseline: Usage;
}

interface Implemented extends Prepared {
  implemented: string;
  child: ChildCall;
}

const childAt = (call: WorktreeCall): Implemented | Problem => {
  const prepared = implementedAt(call.worktree);
  if ("reason" in prepared) return prepared;
  const provider = providerOf(call, prepared.stored);
  return typeof provider === "string"
    ? { ...prepared, child: { ...call, provider } }
    : provider;
};

const providers = { claude: claudeChild, codex: codexChild, agy: agyChild };

const runChild = async (
  provider: Provider,
  run: ChildRun,
  launchPath: string,
  phase: Phase,
): Promise<Outcome> => {
  const usagePhase = {
    ...phase,
    role: run.role ?? phase.side ?? phase.action,
    prompt_bytes: Buffer.byteLength(run.prompt),
  };
  const { once, decode, command } = providers[provider];
  const outcome = await once({
    ...run,
    role: usagePhase.role,
    side: phase.side,
  });
  holding?.ended();
  const turn = decode(outcome, run);
  recordTurnUsage(
    launchPath,
    usagePhase,
    provider,
    turn,
    run,
    outcome.durationMs,
  );
  return childResult(outcome, turn, command, run.timeoutMs);
};

const implementingRun = ({ worktree, model, effort }: WorktreeCall) => ({
  model,
  effort,
  schema: undefined,
  cwd: worktree,
  timeoutMs: CHILD_TIMEOUT_MS,
  everyTurn: true,
});

const reportingRun = (call: WorktreeCall) => ({
  ...implementingRun(call),
  schema: reportSchema,
  writeReport: true,
});

const resumeImplementing = (
  call: ChildCall,
  prompt: string,
  resume: string,
  launchPath: string,
  phase: Phase,
): Promise<Outcome> =>
  runChild(
    call.provider,
    { ...reportingRun(call), prompt, resume },
    launchPath,
    phase,
  );

const verificationTurn =
  (
    prepared: Prepared,
    call: ChildCall,
    prior?: Record<string, unknown> | null,
  ): Ask =>
  async (cwd, prompt, role) => {
    if (role === "mapping") prompt = checkPlan(role, prepared.launch) + prompt;
    else if (role !== "resolve")
      prompt = preflight(role, prepared.launch, prior) + prompt;
    const outcome = await runChild(
      call.provider,
      { ...implementingRun(call), cwd, prompt, role },
      prepared.launchPath,
      { action: "verification", round: 1 },
    );
    const reply = sessionReplyOf(outcome);
    if (typeof reply !== "string")
      return { session_id: reply.session_id, result: reply.result };
    const { code, timedOut, launchFailed, completedWithoutSession } = outcome;
    if (launchFailed) return { reason: "launch", detail: reply };
    if (timedOut) return { reason: "timeout", detail: reply };
    if (code === null) return { reason: "interrupt", detail: reply };
    if (code !== 0) return { reason: "exit", code, detail: reply };
    return {
      reason: completedWithoutSession ? "missing-session" : "missing-result",
      detail: reply,
    };
  };

async function completeTurn(
  prepared: Prepared,
  call: ChildCall,
  action: "implement" | "integrate" | ResumedRound["action"],
  title: string,
  session: unknown,
  base = prepared.stored,
  checkout?: Checkout,
): Promise<Settled | Problem> {
  const { gate, launch, stored } = prepared;
  const conflict = await integrateCopy(
    prepared,
    session,
    verificationTurn(prepared, call),
    () => issueChange(launch, gate.root),
    action,
    checkout,
  );
  if (conflict) return conflict;
  if (base !== stored && stored.integration)
    base.integration = stored.integration;
  return settleTurn(
    call.worktree,
    { ...prepared, stored: base },
    title,
    action,
  );
}

const restorable = (
  { gate: { root }, launch, stored }: Prepared,
  current: string,
) => {
  const { tree, base } = appliedImplementation(stored);
  if (tree && base === launch.base) return current === tree;
  const clean = git(["rev-parse", launch.base + "^{tree}"], root);
  if (!tree) return current === (tree ?? clean);
  if (!nonEmpty(tree) || !nonEmpty(base)) return false;
  if (current === clean) return true;
  const changes = (from: string, to: string) =>
    git(
      [
        "diff",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "--ignore-submodules=none",
        "-z",
        from,
        to,
        "--",
      ],
      root,
    );
  const expected = changes(base, tree);
  return expected !== null && changes(launch.base, current) === expected;
};

const restoreImplementation = (prepared: Prepared, tree: string) => {
  const { root } = prepared.gate;
  const current = treeHash(root);
  return (
    current &&
    (current === tree ||
      (restorable(prepared, current) &&
        applyImplementation(root, current, tree)))
  );
};

const applyImplementation = (root: string, current: string, tree: string) => {
  const patch = git(["diff", "--binary", "--no-renames", current, tree], root);
  return (
    !!patch &&
    git(["apply", "-"], root, process.env, patch + "\n") !== null &&
    treeHash(root) === tree
  );
};

export const implement = async (given: WorktreeCall): Promise<Result> => {
  const { worktree, fresh } = given;
  const prepared = preparedAt(worktree);
  const stop = (problem: Problem, extra?: Record<string, unknown>) =>
    stopped("implement", problem, {
      ...(prepared && parallelFields(prepared.stored)),
      ...extra,
    });
  if (prepared === null) return stop(notPrepared(worktree));
  const { gate, launchPath, launch } = prepared;
  let { stored } = prepared;
  const provider = fresh
    ? chosenProviderOf(given.provider)
    : providerOf(given, stored);
  if (typeof provider !== "string") return stop(provider);
  const call: ChildCall = { ...given, provider };
  const state = implementStateOf(stored);
  if (state === "finished" && !fresh)
    return stop({
      reason: "already-implemented",
      next: recoverWith(worktree, "fresh", "reset-approved"),
      detail: alreadyImplemented(worktree),
    });
  const issueText = agreedTextOf(launch, worktree, "start");
  if ("reason" in issueText) return stop(issueText);

  const parallel = stored.verification !== undefined;
  if (
    given.resumePartial &&
    (!parallel || !objectOf(stored.implement)?.dir || fresh)
  )
    return stop({
      reason: "confirmation-mismatch",
      detail: "No matching interrupted implementation.",
    });
  if (parallel && objectOf(stored.verification)?.base !== launch.base)
    return stop({
      reason: "verification-failed",
      detail: "Agreement not confirmed for the new base.",
    });
  if (parallel) {
    const runner = runnerOf(worktree, launch.base);
    if (runner && !available("executable", runner.file))
      return stop({
        reason: "check-environment",
        detail: "launcher: executable " + runner.file,
        next: resumeWith(worktree, "executable-path"),
      });
  }
  if (parallel && fresh) {
    if (!currentHandoff(prepared))
      return stop({
        reason: "verification-failed",
        detail: "Stale implementation handoff.",
      });
    const current = treeHash(gate.root);
    if (!current || !restorable(prepared, current))
      return stop({
        reason: "verification-failed",
        detail: "Cannot restore implementation over external changes.",
      });
    const applied = appliedImplementation(stored);
    const {
      recorded_runs,
      publications,
      agreement_generation,
      verification,
      invalidated_verification_dirs,
      invalidated_work,
      thread_usage,
    } = stored;
    writeLaunch(
      join(gate.dir, "before-fresh-" + randomUUID() + ".json"),
      stored,
    );
    stored = prepared.stored = {
      ...launch,
      provider,
      recorded_runs,
      publications,
      agreement_generation,
      verification,
      invalidated_verification_dirs,
      invalidated_work,
      thread_usage,
      previous_implementation: applied.tree,
      previous_implementation_base: applied.base,
    };
    writeLaunch(launchPath, stored);
  }
  const prior =
    !fresh && parallel ? lastOf(stored, "parallel_runs") : undefined;
  const earlierWork = objectOf(stored.implement);
  const directory = parallel
    ? !fresh && nonEmpty(earlierWork?.dir)
      ? earlierWork.dir
      : join(gate.dir, "implementation-" + randomUUID())
    : worktree;
  if (
    parallel &&
    !fresh &&
    earlierWork?.dir &&
    (dirname(directory) !== gate.dir ||
      !existsSync(directory) ||
      git(["rev-parse", "--show-toplevel"], directory) !== directory)
  )
    return stop({
      reason: "verification-failed",
      detail: "Cannot resume the saved implementation directory.",
    });
  if (parallel && !existsSync(directory)) {
    if (
      git(["worktree", "add", "--detach", directory, launch.base], worktree) ===
      null
    )
      return stop({
        reason: "child-failed",
        detail: "Cannot isolate implementation.",
      });
    const submodule = fetchSubmodules(directory);
    if (submodule)
      return stop({ reason: "submodule-failed", detail: submodule });
    const install = installDependencies(directory);
    if (install) return stop({ reason: "install-failed", detail: install });
  }
  const confirmed =
    parallel && !fresh
      ? resumeTree(prepared, directory, given.resumePartial)
      : undefined;
  if (typeof confirmed === "object") return stop(confirmed);
  const attempt = parallel ? parallelRun(prepared, directory, confirmed) : null;
  const answered = (reply: Record<string, unknown>) =>
    nonEmpty(reply.session_id) &&
    (nonEmpty(reply.result) || !!reportOf(reply.structured_output));
  const { saved: savedReply, reusable } = pendingImplementation({
    stored,
    launch,
  });
  if (attempt && savedReply && !answered(objectOf(savedReply) ?? {}))
    return stop({
      reason: "child-failed",
      detail: "Missing saved implementation completion answer.",
      next: recoverWith(worktree, "fresh", "reset-approved"),
    });
  if (attempt && !attempt.start())
    return stop({
      reason: "verification-failed",
      detail: "Stale implementation handoff.",
    });
  const worker = { ...call, worktree: directory };
  const saveWork = (record: Record<string, unknown>, pending?: unknown) => {
    const current = currentHandoff(prepared);
    if (!current) return false;
    Object.assign(stored, current, {
      provider,
      implement: record,
      pending_implementation: pending,
    });
    writeLaunch(launchPath, stored);
    return true;
  };

  const startNew = async (): Promise<ImplementChild> => {
    const { recorded_runs, publications, invalidated_verification_dirs } =
      stored;
    const started = {
      issue_digest: launch.issue_digest,
      agreement_generation: stored.agreement_generation,
      started_at: new Date().toISOString(),
    };
    const recordOn = (session_id?: string) => ({
      ...launch,
      agreement_generation: stored.agreement_generation,
      verification: stored.verification,
      invalidated_verification_dirs,
      recorded_runs,
      publications,
      provider,
      implement: { session_id, ...started },
    });
    const sessionId = providers[provider].newSession?.();
    const base = recordOn(sessionId);
    const startedSession = (id?: string) =>
      parallel
        ? saveWork({
            ...started,
            session_id: id,
            dir: directory,
            base: launch.base,
          })
        : writeLaunch(launchPath, recordOn(id));
    startedSession(sessionId);
    const onSession = sessionId === undefined ? startedSession : undefined;
    const prompt =
      promptFor(launch.issue, launch.repository, issueText) +
      "\n" +
      preflight("implement", launch) +
      (parallel
        ? "\nIndependent verification runs concurrently. Prefer new test files and explain edits to existing tests."
        : "");
    const outcome = await runChild(
      provider,
      { ...reportingRun(worker), prompt, sessionId, onSession },
      launchPath,
      { action: "implement", round: 1 },
    );
    return {
      outcome,
      resumed: false,
      issueDigest: launch.issue_digest,
      base,
      baseline: NO_USAGE,
    };
  };
  const resume = async (): Promise<ImplementChild> => {
    const earlier = objectOf(stored.implement) ?? {};
    const prompt =
      resumePrompt(launch.issue, launch.repository, issueText, launch.base) +
      reservedTests(stored) +
      "\n" +
      preflight("implement", launch, objectOf(prior?.implementation));
    const baseline = baselineOf(stored, earlier.session_id);
    const outcome = await resumeImplementing(
      worker,
      prompt,
      earlier.session_id as string,
      launchPath,
      { action: "implement", round: 1 },
    );
    return outcome.sessionLost
      ? startNew()
      : {
          outcome,
          resumed: true,
          issueDigest: earlier.issue_digest,
          base: stored,
          baseline,
        };
  };
  let blocked: Problem | undefined;
  let termination = "child-failed";
  let workerMs = 0;
  const complete = async () => {
    if (!fresh && reusable) {
      termination = "reused";
      return {
        base: stored,
        resumed: true,
        issueDigest: launch.issue_digest,
        reply: reusable,
      };
    }
    const started = Date.now();
    const child =
      state === "unfinished" && !fresh ? await resume() : await startNew();
    workerMs = Date.now() - started;
    const { timedOut, launchFailed, code } = child.outcome;
    termination = timedOut
      ? "timeout"
      : launchFailed
        ? "launch"
        : code === null
          ? "interrupt"
          : code !== 0
            ? "exit"
            : "invalid-response";
    const replied = sessionReplyOf(child.outcome);
    if (typeof replied === "string") return replied;
    if (parallel && !answered(replied))
      return "Missing implementation session or completion answer.";
    for (const value of [replied.structured_output, replied.result]) {
      const outside = (
        typeof value === "string" ? parseObject(value) : objectOf(value)
      )?.outside;
      const condition = implementationBlock(outside);
      if (!condition) continue;
      blocked = {
        reason: "check-environment",
        detail: "implementation: " + condition,
        condition,
        next: resumeWith(worktree, "implementation-environment"),
      };
      return blocked.detail;
    }
    const reply = sinceBaseline(provider, replied, child.baseline);
    if (parallel) {
      const tree = treeHash(directory);
      if (
        !tree ||
        !saveWork(
          {
            dir: directory,
            base: launch.base,
            session_id: reply.session_id,
            tree,
            partial: earlierWork?.partial,
            issue_digest: launch.issue_digest,
            agreement_generation: stored.agreement_generation,
            ...workReply(reply),
            ...recordedUsageOf(provider, reply),
            at: new Date().toISOString(),
          },
          reply,
        )
      )
        return "Stale implementation or unreadable tree.";
    }
    return { ...child, reply };
  };
  using copies = comparisonCopies(gate.root, gate.dir, launch.base);
  const ask = verificationTurn(prepared, call, objectOf(prior?.verification));
  let partial: string | null = null;
  const [child, verification] = await Promise.all([
    complete().then((result) => {
      if (attempt && typeof result === "string") {
        partial = treeHash(directory);
        attempt.implemented(
          blocked?.reason ?? termination,
          workerMs,
          result,
          partial,
          blocked?.condition,
        );
      } else
        attempt?.implemented(
          termination === "reused" ? termination : "submitted",
          workerMs,
        );
      return result;
    }),
    verify(
      prepared,
      issueText.body,
      attempt?.track(ask) ?? ask,
      attempt?.checked,
      copies.checkout,
    ).then((problem) => {
      attempt?.verified(problem);
      return problem;
    }),
  ]);
  if (parallel && !currentHandoff(prepared))
    return stop(
      verification ?? {
        reason: "verification-failed",
        detail: "Stale implementation handoff.",
      },
    );
  if (blocked)
    return stop(issueChange(launch, worktree) ?? verification ?? blocked);
  const submitted = parallel ? treeHash(directory) : null;
  if (
    parallel &&
    typeof child === "string" &&
    submitted !== partial &&
    verification
  )
    return stop(issueChange(launch, worktree) ?? verification);
  if (
    parallel &&
    submitted !==
      (typeof child === "string" ? partial : objectOf(stored.implement)?.tree)
  )
    return stop({
      reason: "verification-failed",
      detail: "Submitted implementation changed in " + directory,
    });
  if (parallel && !stored.delivered_implementation) {
    if (!submitted || !restoreImplementation(prepared, submitted))
      return stop({
        reason: "verification-failed",
        detail: "Cannot restore implementation from " + directory,
      });
    if (typeof child === "string")
      saveWork({ ...objectOf(stored.implement), partial: submitted });
    else {
      stored.delivered_implementation = submitted;
      writeLaunch(launchPath, stored);
    }
  }
  if (parallel && (verification || typeof child === "string")) {
    const drift = issueChange(launch, worktree);
    if (drift) return stop(drift);
  }
  if (verification) return stop(verification);
  if (typeof child === "string")
    return stop({ reason: "child-failed", detail: child });
  const { reply } = child;
  if (parallel) child.base = stored;
  const result = await completeTurn(
    prepared,
    call,
    "implement",
    issueText.title,
    reply.session_id,
    child.base,
    copies.checkout,
  );
  if ("reason" in result) return stop(result);
  const { checks, problem: unsettled, tree } = result;
  const finished = {
    session_id: reply.session_id,
    tree,
    issue_digest: child.issueDigest,
    agreement_generation: stored.agreement_generation,
    ...workReply(reply),
    ...recordedUsageOf(provider, reply),
    at: new Date().toISOString(),
  };
  if (parallel && !currentHandoff(prepared))
    return stop({
      reason: "verification-failed",
      detail: "Handoff changed during implementation checks.",
    });
  writeLaunch(launchPath, {
    ...child.base,
    ...checks,
    ...threadUsageOf(readJson(launchPath)),
    implement:
      parallel && hasPendingImplementation(stored)
        ? stored.implement
        : finished,
    pending_implementation: undefined,
    delivered_implementation: undefined,
    previous_implementation: undefined,
    previous_implementation_base: undefined,
  });
  const shown = {
    session_id: reply.session_id,
    tree,
    ...shownOf(provider, reply, finished),
    ...(child.resumed ? { resumed: true } : {}),
  };
  if (unsettled !== null) return stop(unsettled, shown);
  return { action: "implement", ok: true, ...shown };
};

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

interface CarriedReport extends Report {
  passed?: boolean;
}

interface EvaluationDraft {
  binding: string;
  at: string;
  rerun: Recheck[];
  reviews: Record<Side, TreatedReview>;
  carried: CarriedReport[];
  revised?: Report[];
  batches: Partial<
    Record<
      Side,
      { output: unknown; resume?: string; usage?: unknown; cost_usd?: unknown }
    >
  >[];
  detail?: string;
}

type Unaccepted = { unaccepted: string | null };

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

const assessmentsUnaccepted = (value: unknown): string | null => {
  const assessments = objectOf(value);
  if (assessments === null)
    return `\`assessments\` must be an object with a non-blank string in ${quoted(ASSESSED)}.`;
  const blank = ASSESSED.filter((name) => !nonEmpty(assessments[name]));
  return blank.length === 0
    ? null
    : `\`assessments\` must have a non-blank string in ${quoted(blank)}.`;
};

function regularFilesIn(root: string, tree: string, paths: string[]) {
  const files = new Set<string>();
  const candidates = paths.filter(
    (path) =>
      !path.includes("\0") &&
      path.split("/").every((part) => part && part !== "." && part !== ".."),
  );
  if (!candidates.length) return files;
  const listed = git(
    ["--literal-pathspecs", "ls-tree", "-z", tree, "--", ...candidates],
    root,
  );
  if (!listed?.endsWith("\0")) return files;
  for (const entry of listed.split("\0")) {
    if (/^100(?:644|755) blob [0-9a-f]+\t/.test(entry))
      files.add(entry.slice(entry.indexOf("\t") + 1));
  }
  return files;
}

const DOCUMENTS_UNSHAPED =
  "`documents` must be an array whose every element is an object with a string `path`, a `role` of current, historical, or proposal, and a non-blank `reason`.";

const documentsUnaccepted = (
  value: unknown,
  root: string,
  tree: string,
): string | null => {
  if (!Array.isArray(value)) return DOCUMENTS_UNSHAPED;
  const documents = value.map(objectOf);
  const shaped = documents.every(
    (document) =>
      typeof document?.path === "string" &&
      ROLES.includes(document.role) &&
      nonEmpty(document.reason),
  );
  if (!shaped) return DOCUMENTS_UNSHAPED;
  const paths = documents.map((document) => document?.path as string);
  const unique = [...new Set(paths)];
  const files = regularFilesIn(root, tree, unique);
  const outside = unique.filter((path) => !files.has(path));
  if (outside.length > 0) {
    return `\`documents\` lists ${quoted(outside)}, which is not a regular file of this repository in this worktree as \`git ls-files\` prints it; name such a file in \`assessments.documentation\` instead.`;
  }
  const repeated = repeatedIn(paths);
  return repeated.length === 0
    ? null
    : `\`documents\` lists ${quoted(repeated)} more than once; list each path once.`;
};

const handoffUnaccepted = (value: unknown): string | null =>
  Array.isArray(value) && value.every(nonEmpty)
    ? null
    : "`handoff` must be an array of non-blank strings.";

export const publishedUnaccepted = (
  { assessments, documents, handoff }: Record<string, unknown>,
  root: string,
  tree: string,
): string | null =>
  assessmentsUnaccepted(assessments) ??
  documentsUnaccepted(documents, root, tree) ??
  handoffUnaccepted(handoff);

const reviewOf = (
  provider: Provider,
  reply: Record<string, unknown>,
  keys: readonly string[] | null,
  body: string,
): Review | Unaccepted => {
  const output = objectOf(reply.structured_output);
  if (!output) return { unaccepted: null };
  const findings = findingsOf(output.findings, body);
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
  "its structured_output is not an object whose findings array has, in every element, a quote that is empty or a line the Issue lets the review cite, and a proof whose kind is none, test, or ast-grep with the path, content, and rule that kind asks for";

interface ReviewCall {
  phase: Phase;
  keys: readonly string[] | null;
  body: string;
  launchPath: string;
  baseline: Usage;
}

const runReview = async (
  provider: Provider,
  run: ChildRun,
  { keys, body, launchPath, baseline, phase }: ReviewCall,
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
  const review = reviewOf(provider, first, keys, body);
  if (!("unaccepted" in review)) return review;
  if (!nonEmpty(first.session_id))
    return `${unshaped}, and the JSON has no session_id to ask again in.`;
  const prompt =
    review.unaccepted === null
      ? GIVE_REPLY
      : notAcceptedPrompt(review.unaccepted);
  const { reply: again } = await runChild(
    provider,
    {
      ...run,
      role: "again",
      prompt,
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
    body,
  );
  if ("unaccepted" in answered)
    return `${unshaped}, also after asking once more.${answered.unaccepted === null ? "" : ` ${answered.unaccepted}`}`;
  return answered;
};

export const generatePublication = async (
  call: WorktreeCall,
  evidence: Record<string, unknown>,
  captured?: string,
) => {
  const prepared = childAt(call);
  if ("reason" in prepared) return prepared;
  const {
    launch,
    launchPath,
    child: { provider },
  } = prepared;
  const issue = agreedTextOf(launch, call.worktree);
  if ("reason" in issue) return issue;
  const prompt = publicationPrompt(launch.base, issue, evidence, captured);
  const run = {
    model: call.model,
    effort: call.effort,
    cwd: call.worktree,
    timeoutMs: CHILD_TIMEOUT_MS,
    tools: REVIEW_TOOLS,
    schema: publicationSchema,
    prompt,
  };
  const { reply } = await runChild(provider, run, launchPath, {
    action: "body",
    round: Number(lastOf(prepared.stored, "reviews")?.round),
  });
  return typeof reply === "string"
    ? { error: reply }
    : { output: objectOf(reply.structured_output) };
};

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

const repairReplyTo = (
  stored: Record<string, unknown>,
  reviewRound: unknown,
): string | null => {
  const repair = repairAnswering(stored, reviewRound);
  const reply = repair?.reply;
  if (typeof reply !== "string") return null;
  const toReview =
    (reportOf(repair?.report) ?? legacyReportOf(reply))?.outside ?? reply;
  return toReview !== "" ? toReview : null;
};

const headOf = (root: string): string | null => {
  const result = git(
    ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD", "--"],
    root,
  );
  const match = result?.match(
    /^([0-9a-f]{40}|[0-9a-f]{64})\n(HEAD|refs\/[^\n]+)\n--$/,
  );
  if (!match) return null;
  const [, commit, branch] = match;
  return `${commit} on ${branch === "HEAD" ? "a detached HEAD" : branch}`;
};

const verifyChange = (worktree: string) =>
  guide("verify", "intended-diff", ["resume", worktree]);

export const review = async (call: WorktreeCall): Promise<Result> => {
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
  const notDone = notDoneOf(
    worktree,
    worktreeStateOf(worktree, stored, launch),
  );
  if (notDone !== null) return stop(notDone);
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
  const checkPassed = passedCheckFor(lastOf(stored, "checks"), tree);
  if (
    stored.verification &&
    !checkPassed &&
    (launch.check_required ||
      checkCommandOf(worktree) ||
      checkDetailsOf(worktree, launch.base).command)
  ) {
    return stop(
      unverifiedCheck(
        "The integrated tree needs a passing check before review.",
        worktree,
        "joined",
      ),
    );
  }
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
  const captured =
    state.decision === "reused"
      ? capturedParagraph(
          state.output,
          state.files,
          join(gate.dir, "capture.ts"),
        )
      : undefined;
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);
  const earlier = listOf(stored, "reviews");
  const round = earlier.length + 1;
  const {
    history,
    current: last,
    pending: pendingBefore,
    repairing,
  } = reviewStatus(stored, launch.issue_digest);
  const required = last?.required ?? [];
  if (stored.trial)
    return stop({
      reason: "review-stale",
      detail: "Finish the isolated repair before reviewing.",
    });
  const blocked =
    reviewProblem(gate.root, stored) ??
    (last?.tree === tree && !last.unverified.length && !repairing
      ? pendingProblem(pendingBefore)
      : null);
  if (blocked) return stop(blocked);
  const previous = tracked(
    objectOf(history.at(-1)),
    launch.issue_digest,
    history,
  );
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
  const binding = sha256(
    JSON.stringify([
      gate.root,
      head,
      tree,
      round,
      provider,
      issueText,
      { ...stored, thread_usage: undefined },
    ]),
  );
  const draftPath = join(gate.dir, "evaluation.json");
  const savedDraft = readJson(draftPath, null);
  const draft = objectOf(savedDraft)?.draft as EvaluationDraft | undefined;
  if (draft && draft.binding !== binding)
    return stop({
      reason: "review-stale",
      detail:
        "Saved evaluation expired for round " +
        round +
        " (agreement, base, HEAD, tree, provider or history mismatch): " +
        draftPath,
    });
  if (
    savedDraft !== undefined &&
    (!draft ||
      objectOf(savedDraft)?.seal !== sealPanel(gate.root, stored, { ...draft }))
  )
    return stop({
      reason: "review-stale",
      detail:
        "Inconsistent saved evaluation for round " + round + ": " + draftPath,
    });
  const run = reviewProofs(gate.root);
  const rerun =
    draft?.rerun ??
    (await recheckAll(
      run,
      tree,
      rerunByProof(required, last?.issue_digest !== launch.issue_digest),
      scope,
    ));
  const stale =
    (stored.verification && earlier.length
      ? issueChange(launch, worktree)
      : null) ??
    headMoved() ??
    treeChanged("the proofs ran again");
  if (stale) return stop(stale, { rechecks: rerun });
  if (
    stored.verification &&
    (!currentHandoff(prepared, "integration", "checks") ||
      !passedIntegration(stored, implemented, tree))
  )
    return stop(unverifiedCheck("Verification changed before review."));
  const settled = rerun.filter((recheck) => recheck.state !== "unrunnable");
  const settledByKey = Map.groupBy<unknown, Recheck>(
    settled,
    (result) => result.key,
  );
  const judged = required.filter((entry) => !settledByKey.has(entry.key));
  const reply =
    required.length === 0 ? null : repairReplyTo(stored, last?.round);
  const requiredByKey = Map.groupBy(required, (entry) => entry.key);
  const rechecked = settled.map(({ key, state }) => ({
    ...requiredByKey.get(key)?.[0],
    state,
  }));
  const {
    keys,
    self: selfReview,
    independent: independentReview,
  } = reviewPrompts(launch, issueText, {
    checkPassed,
    captured,
    pending: pendingBefore,
    judged,
    rechecked,
    reply,
  });
  const common = {
    model,
    effort,
    cwd: worktree,
    timeoutMs: CHILD_TIMEOUT_MS,
    tools: REVIEW_TOOLS,
  };
  const { body } = issueText;
  const [self, independent] = draft
    ? [draft.reviews.self, draft.reviews.independent]
    : await Promise.all([
        runReview(
          provider,
          { ...common, ...selfReview, resume: implemented, fork: true },
          {
            phase: { action: "review", round, side: "self" },
            keys,
            body,
            launchPath,
            baseline: baselineOf(stored, implemented),
          },
        ),
        runReview(
          provider,
          { ...common, ...independentReview },
          {
            phase: { action: "review", round, side: "independent" },
            keys,
            body,
            launchPath,
            baseline: NO_USAGE,
          },
        ),
      ]);
  const results = Object.entries({ self, independent });
  const readable = Object.fromEntries(
    results.filter(([, result]) => typeof result !== "string"),
  );
  const moved = headMoved();
  if (moved !== null) return stop(moved, { reviews: readable });
  if (typeof self === "string" || typeof independent === "string") {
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
  if (changedAfter !== null) return stop(changedAfter, { reviews: readable });

  const measure = (finding: Finding) =>
    treat(run, tree, launch.base, body, finding, scope);
  const withTreatments = async (review: Review): Promise<TreatedReview> => ({
    ...review,
    treatments: await Promise.all(review.findings.map(measure)),
  });
  const [mine, other, carried]: [
    TreatedReview,
    TreatedReview,
    EvaluationDraft["carried"],
  ] = draft
    ? [
        structuredClone(draft.reviews.self),
        structuredClone(draft.reviews.independent),
        draft.carried,
      ]
    : await Promise.all([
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
  const progress: EvaluationDraft = draft ?? {
    binding,
    rerun,
    at: new Date().toISOString(),
    reviews: structuredClone(reviews),
    carried,
    batches: [],
  };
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
    ...(checkPassed ? { review_check: "passed" } : {}),
    ...(state.decision === "reused" ? { capture: state.n } : {}),
    issue_digest: launch.issue_digest,
    agreement_generation: stored.agreement_generation,
    at: progress.at,
    self: recordOf(mine),
    independent: recordOf(other),
  };
  const lines = requirementsOf(body).citable_lines.map(citedTextOf);
  const context = panelContext(gate.root, stored, source);
  const stages: Stage[] = [];
  const changed = cases.length ? await scope() : null;
  const panel = {
    context,
    lines,
    stages,
    monitored,
    watch_results: true as const,
    scope:
      changed && "scope" in changed
        ? Object.fromEntries(changed.scope)
        : changed,
  };
  const waivers = waiversOf(history, launch.issue_digest);
  const confirmations = confirmationsOf(history, launch.issue_digest).filter(
    (ref) => cases.some((report) => report.key === ref.key),
  );
  const directories = new Map<string, string>();
  let restoring = !!draft;
  const assess = async (
    phase: Stage["phase"],
    reports: Report[],
    exchange?: Pair,
  ): Promise<Stage> => {
    const input = {
      phase,
      tree,
      base: launch.base,
      issue: issueText,
      lines,
      scope: panel.scope,
      waivers,
      exchange,
      verified: [mine.verified, other.verified],
      original: phase === "initial" ? undefined : cases,
      initial_reasons:
        exchange && stages.length > 1 ? stages[0].votes : undefined,
      confirmations,
      reconcile_proposals:
        phase === "reconsider" &&
        stages.length === 1 &&
        needsProposalExchange(stages[0]),
      cases: reports.map((report) => ({
        ...report,
        measurement: measurementNotes(report),
        token: tokenFor(context, phase, report),
      })),
    };
    const votes: Pair = { self: [], independent: [] };
    const batch = (progress.batches[stages.length] ??= {});
    const stage = { phase, cases: reports, votes };
    const proposals = stages.length === 1 ? stages[0] : undefined;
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
        const answers = prepared.answers(output);
        checkAssessment(
          side,
          answers,
          stage,
          context,
          lines,
          waivers,
          confirmations,
          proposals,
        );
        votes[side] = answers;
      };
      if (batch[side]) validate(batch[side].output);
      const prompt = evaluationPrompt(side, prepared.reference);
      const ask = async (retry?: {
        error: unknown;
        resume: string;
      }): Promise<void> => {
        if (retry) {
          prepared.verify();
          const stale =
            headMoved() ??
            treeChanged("evaluation draft") ??
            issueChange(launch, worktree);
          if (stale) throw Error(stale.detail);
        }
        const run = {
          ...common,
          prompt: retry ? correctionPrompt(retry.error, prompt) : prompt,
          role: retry ? "evaluation-retry" : "evaluation",
          resume: retry?.resume,
          schema: evaluationSchema,
          evidenceDir: dir,
        };
        const { reply: result } = await runChild(provider, run, launchPath, {
          action: "review",
          round,
          side,
        });
        if (typeof result === "string") throw Error(side + ": " + result);
        if (retry && result.session_id !== retry.resume)
          throw Error(side + ": evaluation session changed during correction");
        const resume =
          !retry && nonEmpty(result.session_id) ? result.session_id : undefined;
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
        batch[side] = {
          output: result.structured_output,
          resume,
          ...spentOf(provider, result),
        };
      };
      return { side, ask, verify: prepared.verify };
    });
    const pending = evaluators.filter(({ side }) => !batch[side]);
    if (restoring && pending.length) {
      if (pending.length !== 1 || progress.batches.length !== stages.length + 1)
        throw Error("Inconsistent saved evaluation stage");
      unlinkSync(draftPath);
      restoring = false;
    }
    let tasks = pending.map(({ ask }) => ask());
    let failures;
    do {
      const results = await Promise.allSettled(tasks);
      failures = results.filter((result) => result.status === "rejected");
      if (failures.length) break;
      tasks = evaluators.flatMap(({ side, ask }) => {
        const error = faultWithoutProof(side, stage, proposals);
        if (!error) return [];
        const resume = batch[side]?.resume;
        delete batch[side];
        return [resume ? ask({ error, resume }) : Promise.reject(Error(error))];
      });
    } while (tasks.length);
    for (const evaluator of evaluators) evaluator.verify();
    for (const side of SIDES) {
      const review = reviews[side];
      const reply = batch[side];
      if (reply)
        Object.assign(review, combinedCharges(provider, review, reply));
    }
    if (failures.length) {
      const stale =
        headMoved() ??
        treeChanged("assessment") ??
        issueChange(launch, worktree);
      if (stale) throw Error(stale.detail);
      const detail = failures.map((result) => String(result.reason)).join("\n");
      if (Object.keys(batch).length === 1) {
        progress.detail = detail;
        placeJson(
          draftPath,
          {
            draft: progress,
            seal: sealPanel(gate.root, stored, { ...progress }),
          },
          undefined,
          0o600,
        );
        throw Error(
          detail + ". Saved checkpoint for " + phase + " round " + round,
        );
      }
      throw Error(detail);
    }
    checkVotes(stage, context, lines, waivers, confirmations, proposals);
    stages.push(stage);
    return stage;
  };
  try {
    let projection: Record<string, unknown> = {
      verdict: "accepted",
      required: [],
      rechecks: [],
    };
    if (cases.length) {
      let stage = await assess("initial", cases);
      if (needsProposalExchange(stage))
        stage = await assess("reconsider", cases, stage.votes);
      const revised =
        progress.revised ??
        (await together(
          cases.map(async (item, i) => {
            const { correction, fault } = revisionOf(stages[0], i, stage);
            if (!correction && !fault) return item;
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
        ));
      if (progress.revised || revised.some((item, i) => item !== cases[i])) {
        progress.revised = revised;
        stage = await assess("verification", revised);
      }
      if (exchangeNeeded(stages))
        await assess("reconsider", stage.cases, stage.votes);
    }
    if (restoring)
      throw Error("Inconsistent saved evaluation: no interrupted stage");
    if (previous.length || cases.length)
      projection = { panel, ...project(panel, history, source) };
    const record = {
      ...source,
      self: recordOf(mine),
      independent: recordOf(other),
      ...projection,
    };
    const sealed = {
      ...record,
      ...(projection.panel
        ? { panel_seal: sealPanel(gate.root, stored, record) }
        : { empty_seal: panelContext(gate.root, stored, record) }),
    };
    const saved = { ...sealed, ...decisionHistory(earlier, sealed) };
    const updated = { ...stored, reviews: [...earlier, saved] };
    const stale =
      headMoved() ??
      treeChanged("assessment") ??
      issueChange(launch, worktree) ??
      decisionProblem(gate.root, updated);
    if (stale) return stop(stale, { reviews });
    const current = readJson(launchPath);
    const threads = threadUsageOf(current);
    if (JSON.stringify(current) !== JSON.stringify({ ...stored, ...threads }))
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
      verdict: projection.verdict,
      required: active.required,
      ...(cases.length
        ? { evidence: projection.evidence, pending: active.pending }
        : {}),
      rechecks: projection.rechecks,
      reviews,
    };
  } catch (error) {
    if (restoring)
      return stop({
        reason: "review-stale",
        detail:
          "Cannot replay saved evaluation at " +
          draftPath +
          ". " +
          String(error),
      });
    return stop(
      { reason: "review-failed", detail: String(error) },
      { reviews, stages },
    );
  } finally {
    for (const dir of directories.values()) removeTempDir(dir);
  }
};

const repairLine = (
  entry: unknown,
  review: Record<string, unknown>,
  confirmations: Confirmation[],
): string => {
  const {
    key,
    side,
    location,
    condition,
    problem,
    action,
    reopened,
    basis,
    quote,
    proof,
    in_scope,
  } = objectOf(entry) ?? {};
  const evidence = listOf(review, "evidence")
    .map(objectOf)
    .find((item) => item?.key === key);
  const confirmed =
    evidence &&
    listOf(evidence, "confirmed").map((value) => {
      const {
        expected,
        observed,
        occurrence,
        verification,
        impact,
        comparison,
        quote,
        support,
      } = objectOf(value) ?? {};
      return {
        expected,
        observed,
        occurrence,
        verification,
        impact,
        comparison,
        quote,
        support,
      };
    });
  const resolution = confirmations.findLast((item) => item.key === key);
  const human_require = resolution && {
    round: resolution.round,
    key: resolution.selected,
    reason: resolution.reason,
  };
  return JSON.stringify({
    key,
    side,
    location,
    condition,
    problem,
    action,
    reopened,
    basis,
    quote,
    proof,
    in_scope,
    confirmed,
    human_require,
  });
};

const heldReread = (prepared: SavedWork, action: ResumedRound["action"]) =>
  action === "reread" ? undefined : pendingWork(prepared).reread?.record;

const runRound = async (
  prepared: Implemented,
  prompt: string,
  before: string | null,
  title: string,
  round: ResumedRound,
  checkout?: Checkout,
): Promise<Result> => {
  const { action } = round;
  const { stored, launch, launchPath, implemented, child: call } = prepared;
  const baseline = baselineOf(stored, implemented);
  const replied = sessionReplyOf(
    await resumeImplementing(call, prompt, implemented, launchPath, {
      action,
      round: listOf(stored, `${action}s`).length + 1,
    }),
  );
  if (typeof replied === "string")
    return stopped(action, { reason: "child-failed", detail: replied });
  const reply = sinceBaseline(call.provider, replied, baseline);
  const turn = { round, before, reply };
  if (stored.verification) {
    const current = currentHandoff(prepared);
    if (!current)
      return stopped(action, {
        reason: "verification-failed",
        detail: "Verification handoff changed during work.",
      });
    const updated = {
      ...current,
      pending_turn: {
        ...turn,
        base: launch.base,
        issue_digest: launch.issue_digest,
        agreement_generation: stored.agreement_generation,
        implemented,
      },
      pending_reread: heldReread(prepared, action),
    };
    writeLaunch(launchPath, updated);
    Object.assign(stored, updated);
  }

  return finishRound(prepared, title, turn, checkout);
};

type AnsweredRound = {
  round: ResumedRound;
  before: string | null;
  reply: Record<string, unknown>;
  trial?: Trial;
};

const finishRound = async (
  prepared: Implemented,
  title: string,
  { round, before, reply, trial }: AnsweredRound,
  checkout?: Checkout,
): Promise<Result> => {
  const { action } = round;
  const { stored, launch, launchPath, implemented, child: call } = prepared;
  const key = `${action}s`;
  const earlier = listOf(stored, key);
  const result = await completeTurn(
    prepared,
    call,
    action,
    title,
    trial ? implemented : reply.session_id,
    stored,
    checkout,
  );
  if ("reason" in result) return stopped(action, result);
  const { checks, problem, tree } = result;
  const record = {
    round: earlier.length + 1,
    ...(round.action === "repair" ? { review_round: round.reviewRound } : {}),
    session_id: reply.session_id,
    tree,
    changed: tree !== before,
    ...(action === "reread"
      ? {
          issue_digest: launch.issue_digest,
          agreement_generation: stored.agreement_generation,
        }
      : {}),
    ...(round.action === "continue" && round.failed
      ? { capture: round.failed.n }
      : {}),
  };
  const entry = {
    ...record,
    ...(trial && sealedTrial(trial)),
    ...(round.action === "repair" ? { targets: round.targets } : {}),
    ...(action === "continue" ? { done: problem === null } : {}),
    ...workReply(reply),
    ...recordedUsageOf(call.provider, reply),
    at: new Date().toISOString(),
  };
  const recorded =
    action !== "reread" ||
    problem === null ||
    problem.reason === "check-failed";
  writeLaunch(launchPath, {
    ...stored,
    ...(trial && { trial: undefined, trial_seal: undefined }),
    ...(recorded && {
      pending_turn: undefined,
      pending_reread: heldReread(prepared, action),
    }),
    ...checks,
    ...threadUsageOf(readJson(launchPath)),
    ...(recorded ? { [key]: [...earlier, entry] } : {}),
  });
  const shown = { ...record, ...shownOf(call.provider, reply, entry) };
  return problem
    ? stopped(action, problem, shown)
    : { action, ok: true, ...shown };
};

const finishPending = (prepared: Implemented) => {
  const pending = pendingWork(prepared).turn;
  if (!pending) return null;
  const issue = agreedTextOf(prepared.launch, prepared.gate.root);
  return "reason" in issue
    ? stopped(pending.round.action, issue)
    : finishRound(prepared, issue.title, pending);
};

const finishLegacyTrial = (
  prepared: Implemented,
  issue: IssueText,
  saved: Trial,
) => {
  const { gate, launch, stored, launchPath } = prepared;
  const trial: Trial = saved.decision
    ? saved
    : {
        ...saved,
        decision: "skip",
        reason: saved.reason ?? "Optional edit left in " + saved.dir,
      };
  const { before, dir, targets } = trial;
  const stale = issueChange(launch, gate.root);
  if (stale) return stopped("repair", stale);
  if (trial.pending) return stopped("repair", pendingProblem([trial.pending])!);
  if (
    !isDeepStrictEqual(readJson(launchPath), stored) ||
    !applyTrial(gate.root, trial)
  )
    return stopped("repair", {
      reason: "review-stale",
      next: verifyChange(gate.root),
      detail:
        "Cannot separate the reviewed improvement from other edits. Preserved " +
        dir,
    });
  const round = {
    action: "repair" as const,
    reviewRound: trial.review_round,
    targets: targets.map((t) => t.key),
  };
  const reply = trial.reply ?? {
    session_id: prepared.implemented,
    result: trial.reason,
  };
  return finishRound(prepared, issue.title, { round, before, reply, trial });
};

export const repair = async (call: WorktreeCall): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "repair");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const pending = finishPending(prepared);
  if (pending) return pending;
  const { gate, stored, launch } = prepared;
  if (listOf(stored, "reviews").length === 0)
    return stop({
      reason: "not-reviewed",
      next: resumeWith(worktree),
      detail: `launch.json of ${worktree} has no review record.`,
    });
  const {
    history,
    current: last,
    sameIssue,
  } = reviewStatus(stored, launch.issue_digest);
  if (last === null)
    return stop({
      reason: "not-reviewed",
      next: resumeWith(worktree),
      detail: `The last review record of ${worktree} has no required array.`,
    });
  const blocked =
    reviewProblem(gate.root, stored) ??
    (last.repairable.length ? null : pendingProblem(last.pending));
  if (blocked) return stop(blocked);
  const required = last.repairable;
  if (stored.trial) {
    const trial = stored.trial as Trial;
    if (
      trial.review_round !== last.round ||
      trial.before !== last.tree ||
      trial.issue_digest !== launch.issue_digest ||
      trial.generation !== stored.agreement_generation ||
      !isDeepStrictEqual(candidates(stored, last), trial.targets)
    )
      return stop({
        reason: "review-stale",
        detail: "The improvement no longer matches the current review.",
      });
    const issue = agreedTextOf(launch, worktree);
    return "reason" in issue
      ? stop(issue)
      : finishLegacyTrial(prepared, issue, trial);
  }
  if (!required.length) {
    return stop({
      reason: "nothing-to-repair",
      next: resumeWith(worktree),
      detail: `The last review of ${worktree} left no required finding.`,
    });
  }
  const before = treeHash(gate.root);
  if (before !== last.tree) {
    return stop({
      reason: "review-stale",
      next: verifyChange(worktree),
      detail: `The last review saw the working tree ${String(last.tree)}, and it is ${before} now.`,
    });
  }
  if (!sameIssue) {
    return stop({
      reason: "review-stale",
      next: verifyChange(worktree),
      detail: `The last review judged a version of Issue #${launch.issue} other than the agreed one.`,
    });
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);

  const stopBeforeRepair = convergenceStop(worktree, stored, last);
  if (
    stopBeforeRepair?.kind === "stop" &&
    stopBeforeRepair.reason === "not-converging"
  )
    return stop(stopBeforeRepair);
  const confirmations = confirmationsOf(history, launch.issue_digest);
  const prompt = repairPrompt(
    launch.issue,
    launch.base,
    required.map((item) => repairLine(item, last, confirmations)).join("\n"),
  );
  return runRound(prepared, prompt, before, issueText.title, {
    action: "repair",
    reviewRound: last.round,
    targets: required.map((item) => item.key),
  });
};

export const needsReread = ({ stored, launch }: SavedWork) => {
  const read = lastOf(stored, "rereads") ?? objectOf(stored.implement);
  return (
    pendingVerification(stored) ||
    lastOf(stored, "agreement_changes")?.rereads ===
      listOf(stored, "rereads").length ||
    read?.agreement_generation !== stored.agreement_generation ||
    read?.issue_digest !== launch.issue_digest
  );
};

export const reread = async (call: WorktreeCall): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "reread");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const { gate, stored, launch } = prepared;
  if (!needsReread(prepared)) {
    return stop({
      reason: "nothing-to-reread",
      next: resumeWith(worktree),
      detail: `The implementing session of ${worktree} has already read the agreed version of Issue #${launch.issue}.`,
    });
  }
  const issueText = agreedTextOf(launch, worktree, "start");
  if ("reason" in issueText) return stop(issueText);

  const before = treeHash(gate.root);
  using copies = comparisonCopies(gate.root, gate.dir, launch.base);
  if (stored.verification !== undefined) {
    const problem = await verify(
      prepared,
      issueText.body,
      verificationTurn(prepared, prepared.child),
      undefined,
      copies.checkout,
    );
    const failure = issueChange(launch, gate.root) ?? problem;
    if (failure) return stop(failure);
  }
  const pending = pendingWork(prepared).reread;
  if (pending)
    return await finishRound(
      prepared,
      issueText.title,
      { ...pending, before: pending.before ?? before },
      copies.checkout,
    );
  const prompt =
    rereadPrompt(launch.issue, launch.repository, issueText, launch.base) +
    reservedTests(stored);
  return await runRound(
    prepared,
    prompt,
    before,
    issueText.title,
    { action: "reread" },
    copies.checkout,
  );
};

const capturePromptOf = (
  launch: Launch,
  { exit_code, log_tail }: Record<string, unknown>,
) =>
  captureFailedPrompt({
    ...launch,
    how:
      typeof exit_code === "number"
        ? `with exit code ${exit_code}`
        : "without an exit code",
    logTail: typeof log_tail === "string" ? log_tail : "",
  });

export const continueWork = async (
  call: WorktreeCall,
  source: "direct" | "run" = "direct",
): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "continue");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const pending = finishPending(prepared);
  if (pending) return pending;
  const { gate, stored, launch } = prepared;
  const failedCheck = failedCheckOf(stored);
  if (failedCheck?.timed_out && stored.verification) {
    if (source === "run") return stop(checkFailure(worktree, failedCheck));
    const tree = treeHash(gate.root);
    if (!tree || tree !== failedCheck.tree)
      return stop({
        reason: "tree-changed",
        detail: "Tree changed since the timed out check.",
        next: resumeWith(worktree),
      });
    return rejoinPrepared(prepared, "continue");
  }
  const state = restack(worktree, stored, launch);
  if ("reason" in state) return stop(state);
  if (!state.done && state.unreadable)
    return stop({ reason: "worktree-unreadable", detail: state.detail });
  const tree = state.done && failedCheck === null ? treeHash(gate.root) : null;
  const plan = tree === null ? null : captureStateOf(prepared, tree);
  const unrepaired = plan?.decision === "execute" ? plan.failed : null;
  let prompt =
    failedCheck ??
    (state.done
      ? unrepaired && capturePromptOf(launch, unrepaired)
      : continuePrompt(
          launch.issue,
          launch.repository,
          launch.base,
          state.detail,
        ));
  if (prompt === null) {
    return stop({
      reason: "nothing-to-continue",
      next: resumeWith(worktree),
      detail: `The change in ${worktree} is already committed onto ${commitOntoOf(stored, launch)}, so no work is left to finish.`,
    });
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);

  const before = treeHash(gate.root);
  if (typeof prompt !== "string") {
    const command = checkCommandOf(worktree);
    if (source === "run" && command === null && !prompt.joined)
      return stop(checkFailure(worktree, prompt));
    prompt = checkFailedPrompt({
      ...launch,
      command: prompt.joined
        ? "joined test cases"
        : (command?.join(" ") ?? "check:feedback"),
      exitCode: prompt.exit_code,
      logTail: prompt.log_tail,
    });
  }
  const active = currentReviewOf(stored);
  if (active?.pending.length && repairAnswering(stored, active.round)) {
    prompt +=
      "\nFinish only the independent repairs and their checks. Leave pending questions and dependent repairs untouched. Repair targets:\n" +
      active.repairable.map((item) => JSON.stringify(item)).join("\n");
  }
  return runRound(prepared, prompt, before, issueText.title, {
    action: "continue",
    failed: unrepaired ?? undefined,
  });
};

export const rejoin = async (call: WorktreeCall): Promise<Result> => {
  const prepared = childAt(call);
  if ("reason" in prepared) return stopped("integrate", prepared);
  return rejoinPrepared(prepared, "integrate");
};

const rejoinPrepared = async (
  prepared: Implemented,
  action: "continue" | "integrate",
): Promise<Result> => {
  const { gate, launch, launchPath, implemented, child } = prepared;
  const issue = agreedTextOf(launch, gate.root);
  if ("reason" in issue) return stopped(action, issue);
  const result = await completeTurn(
    prepared,
    child,
    action,
    issue.title,
    implemented,
  );
  if ("reason" in result) return stopped(action, result);
  const { checks, problem, tree } = result;
  const current = currentHandoff(prepared, "integration", "checks");
  if (!current)
    return stopped(action, {
      reason: "verification-failed",
      detail: "Handoff changed during checks.",
    });
  writeLaunch(launchPath, { ...current, ...checks });
  if (!problem && (!tree || treeHash(gate.root) !== tree))
    return stopped(action, {
      reason: "tree-changed",
      detail: "The working tree changed after settlement.",
      next: resumeWith(gate.root),
    });
  return problem ? stopped(action, problem) : { action, ok: true };
};

const launchFileOf = (worktree: string): string | null => {
  const gate = gateAt(worktree);
  return gate === null ? null : join(gate.dir, LAUNCH_FILE);
};

interface SavedReply {
  reply: string;
  at: string;
  report: WorkReport | null;
}

function lastReplyOf(stored: Record<string, unknown>): SavedReply | null {
  let latest: SavedReply | null = null;
  for (const record of [
    stored.implement,
    ...listOf(stored, "repairs"),
    ...listOf(stored, "rereads"),
    ...listOf(stored, "continues"),
  ]) {
    const { reply, at, report } = objectOf(record) ?? {};
    const time = typeof at === "string" ? at : "";
    if (typeof reply !== "string" || (latest && time < latest.at)) continue;
    const structured = reportOf(report);
    if (reply || structured) latest = { reply, at: time, report: structured };
  }
  return latest;
}

const checkEvidenceOf = (stored: Record<string, unknown>, tree: unknown) => {
  const check = lastOf(stored, "checks");
  return {
    last_check: check,
    last_capture: lastOf(stored, "captures"),
    review_check: passedCheckFor(check, tree) ? "passed" : null,
  };
};

export const inspect = (
  { worktree, runId }: WorktreeCall,
  detailed = true,
): Result => {
  const prepared = preparedAt(worktree);
  if (!prepared) return stopped("inspect", notPrepared(worktree));
  const { stored, launch, launchPath } = prepared;
  const current = currentReviewOf(stored);
  const summary = unresolvedOf(stored, current);
  if ("reason" in summary)
    return stopped("inspect", summary, { reviews: stored.reviews });
  const reply = lastReplyOf(stored);
  const reviews = listOf(stored, "reviews");
  const last = objectOf(reviews.at(-1));
  const usage = usageOf(prepared.gate.dir, detailed);
  return {
    action: "inspect",
    ok: true,
    launch_file: launchPath,
    repository: launch.repository,
    issue: launch.issue,
    branch: launch.branch,
    base: launch.base,
    worktree: prepared.gate.root,
    head: git(["rev-parse", "HEAD"], prepared.gate.root),
    last_publication: lastOf(stored, "publications"),
    verified: {
      self: objectOf(last?.self)?.verified ?? null,
      independent: objectOf(last?.independent)?.verified ?? null,
    },
    ...(last?.evidence || last?.decisions
      ? { required: current?.required ?? effective(last).required }
      : {}),
    ...summary,
    ...decisionFields(worktree, stored, current),
    implement_reply: objectOf(stored.implement)?.reply ?? null,
    latest_reply: reply?.reply ?? null,
    review_output_tokens: usage.review_output_tokens,
    ...(detailed
      ? {
          reviews: stored.reviews ?? null,
          improvements: [
            ...listOf(stored, "repairs").map((entry) => objectOf(entry)?.trial),
            stored.trial,
          ].filter(Boolean),
          ...parallelFields(stored),
          parallel_timing: parallelTiming(stored),
          test_comparison: stored.test_comparison,
          ...runsOf(prepared.gate.dir, runId),
          usage_history: usage.usage_history,
          ...stageTimingOf(prepared.gate.dir),
        }
      : {
          provider: recordedProviderOf(stored),
          last_parallel: lastOf(stored, "parallel_runs"),
        }),
    ...checkEvidenceOf(stored, current?.tree),
    check_required: launch.check_required ?? false,
    no_publish: launch.no_publish ?? false,
    capture_script: join(prepared.gate.dir, "capture.ts"),
    report: reportFieldOf(reply),
    verdicts: reviews.map((review) => objectOf(review)?.verdict ?? null),
  };
};

const reportFieldOf = (
  entry: SavedReply | null,
): Record<string, string> | null => {
  if (entry === null) return null;
  const { reply } = entry;
  const report = entry.report ?? legacyReportOf(reply);
  return report === null
    ? { reply }
    : {
        cannot_reach: report.cannot_reach,
        better_approach: report.better_approach,
      };
};

export const runFields = (
  call: WorktreeCall,
  prepared = preparedAt(call.worktree),
  progress?: ReturnType<typeof runProgress>,
): Record<string, unknown> => {
  const stored = prepared?.stored ?? {};
  const current = currentReviewOf(stored);
  return {
    verdict: current?.verdict ?? null,
    required: current?.required ?? [],
    ...decisionFields(call.worktree, stored, current),
    report: reportFieldOf(lastReplyOf(stored)),
    rounds: listOf(stored, "reviews").length,
    ...(progress ??
      runProgress(
        recordedProviderOf(stored) ?? chosenProviderOf(call.provider),
      )),
    ...parallelFields(stored),
    launch_file: prepared?.launchPath ?? launchFileOf(call.worktree),
  };
};
