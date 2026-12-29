import {
  convergenceStop,
  reviewProblem,
  repairAnswering,
  reviewStatus,
  currentReviewOf,
} from "./review/history.ts";
import {
  type Checkout,
  comparisonCopies,
  currentHandoff,
  pendingVerification,
  verify,
} from "./verification/independent.ts";
import {
  baselineOf,
  recordedUsageOf,
  sinceBaseline,
  threadUsageOf,
} from "./usage.ts";
import { readJson, treeHash } from "../../_lib/gate.ts";
import { sessionReplyOf } from "./child/session.ts";
import {
  pendingWork,
  type SavedWork,
  type ResumedRound,
  lastOf,
  listOf,
  type WorktreeCall,
  writeLaunch,
} from "./launch/state.ts";
import { objectOf } from "../../_lib/repository.ts";
import {
  type Result,
  verifyChange,
  resumeWith,
  stopped,
} from "./launch/recovery.ts";
import { worktreeStateOf, unfinishedWork } from "./launch/commit.ts";
import {
  captureFailedPrompt,
  continuePrompt,
  checkFailedPrompt,
  repairPrompt,
  rereadPrompt,
} from "./prompts.ts";
import { checkCommandOf, checkFailure, failedCheckOf } from "./check.ts";
import { failedCaptureOf } from "./capture/capture.ts";
import {
  type Confirmation,
  confirmationsOf,
  pendingProblem,
} from "./review/decisions.ts";
import {
  type Implemented,
  childAt,
  resumeImplementing,
  verificationTurn,
} from "./child/run.ts";
import { agreedTextOf, issueChange } from "./launch/context.ts";
import { workReply, shownOf, completeTurn } from "./implement.ts";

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

  return finishRound(prepared, turn, checkout);
};

type AnsweredRound = {
  round: ResumedRound;
  before: string | null;
  reply: Record<string, unknown>;
};

const finishRound = async (
  prepared: Implemented,
  { round, before, reply }: AnsweredRound,
  checkout?: Checkout,
): Promise<Result> => {
  const { action } = round;
  const { stored, launch, launchPath, child: call } = prepared;
  const key = `${action}s`;
  const earlier = listOf(stored, key);
  const result = await completeTurn(
    prepared,
    call,
    action,
    reply.session_id,
    checkout,
  );
  if ("reason" in result) return stopped(action, result);
  const { problem, tree } = result;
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
  };
  const last = lastOf(stored, "checks");
  const entry = {
    ...record,
    ...(last?.outcome === "failed" && !problem && { retry_check: last.n }),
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
    ...(recorded && {
      [key]: [...earlier, entry],
      pending_turn: undefined,
      pending_reread: heldReread(prepared, action),
    }),
    ...threadUsageOf(readJson(launchPath)),
    ...(entry.report?.capture_required && { capture_required: true }),
  });
  const shown = { ...record, ...shownOf(call.provider, reply, entry) };
  return problem
    ? stopped(action, problem, shown)
    : { action, ok: true, ...shown };
};

const finishPending = (prepared: Implemented) => {
  const pending = pendingWork(prepared).turn;
  if (!pending) return null;
  const issue = issueChange(prepared.launch, prepared.gate.root);
  return issue
    ? stopped(pending.round.action, issue)
    : finishRound(prepared, pending);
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
  const status = reviewStatus(stored, launch.issue_digest);
  const { history, current: last, sameIssue } = status;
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
  const drift = issueChange(launch, worktree);
  if (drift) return stop(drift);

  const stopBeforeRepair = convergenceStop(worktree, stored, status);
  if (stopBeforeRepair?.reason === "not-converging")
    return stop(stopBeforeRepair);
  const confirmations = confirmationsOf(history, launch.issue_digest);
  const prompt = repairPrompt(
    launch.issue,
    launch.base,
    required.map((item) => repairLine(item, last, confirmations)).join("\n"),
  );
  return runRound(prepared, prompt, before, {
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
  const { gate, launch } = prepared;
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
  using copies = comparisonCopies(gate, launch.base);
  const problem = await verify(
    prepared,
    issueText.body,
    verificationTurn(prepared, prepared.child),
    copies.checkout,
  );
  const failure = issueChange(launch, gate.root) ?? problem;
  if (failure) return stop(failure);
  const pending = pendingWork(prepared).reread;
  if (pending)
    return await finishRound(
      prepared,
      { ...pending, before: pending.before ?? before },
      copies.checkout,
    );
  const prompt = rereadPrompt(
    launch.issue,
    launch.repository,
    issueText,
    launch.base,
  );
  return await runRound(
    prepared,
    prompt,
    before,
    { action: "reread" },
    copies.checkout,
  );
};

export const continueTurn = async (
  call: WorktreeCall,
  source: "direct" | "run" | { reason: string } = "direct",
): Promise<Result | { retryTree: string }> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "continue");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const pending = finishPending(prepared);
  if (pending) return pending;
  const { gate, stored, launch } = prepared;
  const failedCheck = failedCheckOf(stored);
  if (failedCheck && !failedCheck.joined && failedCheck.timed_out) {
    if (source === "run") return stop(checkFailure(worktree, failedCheck));
    const tree = treeHash(gate.root);
    if (!tree || tree !== failedCheck.tree)
      return stop({
        reason: "tree-changed",
        detail: "Tree changed since the timed out check.",
        next: resumeWith(worktree),
      });
    const joined = await rejoinPrepared(prepared, "continue");
    return joined.ok ? { retryTree: tree } : joined;
  }
  const state = worktreeStateOf(worktree, stored, launch);
  if (!state.done && state.unreadable)
    return stop({ reason: "worktree-unreadable", detail: state.detail });
  const before = treeHash(gate.root);
  const unfinished = unfinishedWork(state, stored, before);
  const detail = unfinished
    ? `launch.ts judged it not done: ${unfinished.detail}`
    : null;
  const reason = typeof source === "object" ? source.reason : detail;
  let prompt =
    failedCheck ??
    (reason &&
      continuePrompt(launch.issue, launch.repository, launch.base, reason));
  if (source === "direct" && !prompt && before) {
    const failed = failedCaptureOf(prepared, before);
    if (failed) prompt = captureFailedPrompt({ ...failed, ...launch });
  }
  if (prompt === null) {
    return stop({
      reason: "nothing-to-continue",
      next: resumeWith(worktree),
      detail: `There is no unfinished work to continue in ${worktree}.`,
    });
  }
  const drift = issueChange(launch, worktree);
  if (drift) return stop(drift);

  if (typeof prompt !== "string" && prompt.joined)
    prompt = checkFailedPrompt({
      ...launch,
      joined: true,
      logTail: prompt.evidence(),
    });
  else if (typeof prompt !== "string") {
    const command = checkCommandOf(worktree, launch.required_scripts);
    if (source === "run" && !command)
      return stop(checkFailure(worktree, prompt));
    prompt = checkFailedPrompt({
      ...launch,
      command: command
        ? [command[0], "run", prompt.script ?? command[2]].join(" ")
        : "unavailable",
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
  return runRound(prepared, prompt, before, {
    action: "continue",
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
  const { gate, launch, implemented, child } = prepared;
  const issue = issueChange(launch, gate.root);
  if (issue) return stopped(action, issue);
  const result = await completeTurn(prepared, child, action, implemented);
  if ("reason" in result) return stopped(action, result);
  if (result.problem) return stopped(action, result.problem);
  return { action, ok: true };
};
