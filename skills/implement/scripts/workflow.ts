import { isDeepStrictEqual } from "node:util";
import { passedIntegration } from "./verification/independent.ts";
import { reviewedAt } from "./review/decisions.ts";

import {
  type Prepared,
  type SavedWork,
  notPrepared,
  lastOf,
  pendingWork,
  finishedSessionOf,
  type ChildCall,
  type WorktreeCall,
  writeLaunch,
  listOf,
} from "./launch/state.ts";
import {
  type WorktreeState,
  worktreeStateOf,
  unfinishedWork,
} from "./launch/commit.ts";
import {
  unverifiedCheck,
  recoverWith,
  resumeWith,
  type Result,
  type Problem,
  guide,
  stopped,
} from "./launch/recovery.ts";
import { providerOf } from "./child/provider.ts";
import { runLog } from "./usage.ts";
import {
  type CurrentReview,
  reviewPlan,
  convergenceStop,
  recordProblem,
} from "./review/history.ts";
import { treeHash } from "../../_lib/gate.ts";
import type { IssueText } from "./prompts.ts";
import {
  capture,
  captureStateOf,
  invalidCapture,
  type ReusedCapture,
} from "./capture/capture.ts";
import {
  checkCommandOf,
  checkFailure,
  failedCheckOf,
  checkForTree,
  startIsolation,
  type Isolation,
} from "./check.ts";
import { type Finalization, finalize } from "./finalize.ts";
import { runFields } from "./inspect.ts";
import { implement } from "./implement.ts";
import { review } from "./review/run.ts";
import { repair, reread, continueTurn, rejoin, needsReread } from "./rounds.ts";
import { agreedTextOf } from "./launch/context.ts";
const stepsByAction = {
  integrate: rejoin,
  implement,
  reread,
  repair,
  review,
  continue: (call: WorktreeCall) => continueWork(call, "run"),
  capture,
};

export type StepAction = keyof typeof stepsByAction;
interface Stop extends Problem {
  kind: "stop";
}
type Action = { kind: "call"; action: StepAction } | Stop;
type Finalize = { kind: "finalize" } & Finalization;
type Next = Action | Finalize | { kind: "done" };

function unfinishedStep(
  prepared: Prepared,
  tree: string | null,
  state: WorktreeState,
): Action | null {
  const unfinished = unfinishedWork(state, prepared.stored, tree);
  if (!unfinished) return null;
  if (unfinished.unreadable)
    return { kind: "stop", reason: "not-done", detail: unfinished.detail };
  const last = lastOf(prepared.stored, "continues");
  if (last?.done !== false || last.tree !== tree)
    return { kind: "call", action: "continue" };
  return {
    kind: "stop",
    reason: "not-done",
    detail: `continue round ${String(last.round)} ended with the change still not committed onto its target commit, and the working tree has not changed since.`,
    next: recoverWith(prepared.gate.root, "continue", "retry-approved"),
  };
}

export function resumePlan(prepared: SavedWork): Action | null {
  const { stored } = prepared;
  if (finishedSessionOf(stored) === null)
    return { kind: "call", action: "implement" };
  if (needsReread(prepared)) return { kind: "call", action: "reread" };
  const turn = pendingWork(prepared).turn?.round;
  if (turn) return { kind: "call", action: turn.action };
  return null;
}

export interface Accepted {
  prepared: Prepared;
  kind: "done";
  review: CurrentReview;
  state: WorktreeState;
  shot: ReusedCapture | null;
  agreement: IssueText;
}

export type PublicationPurpose = "inspect" | "publish" | "recover" | "repair";
type Mode = PublicationPurpose | "run" | { retryTree: string };
export function nextOf(
  worktree: string,
  prepared: Prepared | null,
  purpose: PublicationPurpose,
): Action | Accepted;
export function nextOf(
  worktree: string,
  prepared: Prepared | null,
  purpose: Mode,
): Action | Accepted | Finalize;
export function nextOf(
  worktree: string,
  prepared: Prepared | null,
  purpose: Mode,
): Action | Accepted | Finalize {
  if (prepared === null) return { kind: "stop", ...notPrepared(worktree) };
  const { gate, stored, launch } = prepared;
  const problem = recordProblem(gate.root, stored);
  if (problem) return { kind: "stop", ...problem };
  const resume = resumePlan(prepared);
  if (resume) return resume;
  const failed = failedCheckOf(stored);
  const retry = typeof purpose === "object" ? purpose.retryTree : undefined;
  const running = purpose === "run" || retry !== undefined;
  if (retry !== undefined) {
    if (!failed || failed.joined || !failed.timed_out || failed.tree !== retry)
      return {
        kind: "stop",
        ...unverifiedCheck("The timed out check changed during integration."),
      };
  } else if (failed) {
    if (
      running &&
      ((!failed.joined && failed.timed_out) ||
        failed.action === "continue" ||
        (!failed.joined &&
          checkCommandOf(worktree, launch.required_scripts) === null))
    ) {
      return { kind: "stop", ...checkFailure(worktree, failed) };
    }
    return { kind: "call", action: "continue" };
  }
  const tree = treeHash(gate.root);
  if (retry !== undefined && tree !== retry)
    return {
      kind: "stop",
      reason: "tree-changed",
      detail: "The timed out tree changed during integration.",
      next: resumeWith(worktree),
    };
  const state = worktreeStateOf(worktree, stored, launch);
  const unfinished = unfinishedStep(prepared, tree, state);
  if (
    !unfinished &&
    !passedIntegration(stored, finishedSessionOf(stored), tree)
  )
    return { kind: "call", action: "integrate" };
  const plan = reviewPlan(stored, launch.issue_digest, tree);
  switch (plan.kind) {
    case "stop":
      return { kind: "stop", ...plan.pending };
    case "refresh":
    case "review":
      if (
        plan.kind === "refresh" &&
        !plan.repairing &&
        unfinished?.kind === "call"
      )
        return { kind: "stop", ...plan.pending };
      if (unfinished) return unfinished;
      return {
        kind: "call",
        action:
          tree && captureStateOf(prepared, tree).decision === "execute"
            ? "capture"
            : "review",
      };
    case "repair":
      return (
        convergenceStop(worktree, stored, plan.status) ?? {
          kind: "call",
          action: "repair",
        }
      );
  }
  const { current } = plan;
  const capture = captureStateOf(
    prepared,
    plan.tree,
    purpose === "publish" ? "publish" : "review",
  );
  if (capture.decision === "execute") {
    if (!running && capture.invalid)
      return { kind: "stop", ...invalidCapture(worktree, capture.invalid) };
    return unfinished ?? { kind: "call", action: "capture" };
  }
  const shot = capture.decision === "reused" ? capture : null;
  if (!shot && current.capture !== undefined)
    return {
      kind: "stop",
      reason: "not-captured",
      detail: "The reviewed capture is missing.",
      next: resumeWith(worktree, "media-recapture"),
    };
  if (shot && shot.n !== current.capture)
    return unfinished ?? { kind: "call", action: "review" };
  const agreement = agreedTextOf(
    launch,
    worktree,
    purpose === "inspect" ? "inspect" : undefined,
  );
  if ("reason" in agreement) return { kind: "stop", ...agreement };
  if (running && unfinished) return unfinished;
  const command = checkForTree(prepared, plan.tree, "final");
  if (command && "reason" in command) return { kind: "stop", ...command };
  if (running && (!state.done || command))
    return {
      kind: "finalize",
      prepared,
      tree: plan.tree,
      title: agreement.title,
      command,
    };
  if (command)
    return {
      kind: "stop",
      ...unverifiedCheck("No passing local check for the reviewed tree."),
    };
  return {
    kind: "done",
    prepared,
    review: current,
    state,
    shot,
    agreement,
  };
}

export async function continueWork(
  call: WorktreeCall,
  source?: Parameters<typeof continueTurn>[1],
): Promise<Result> {
  const result = await continueTurn(call, source);
  if ("ok" in result) return result;
  const { worktree } = call;
  const next = nextOf(worktree, reviewedAt(worktree), result);
  if (next.kind === "finalize")
    return { ...(await finalize(next)), action: "continue" };
  if (next.kind === "stop") return stopped("continue", next);
  if (next.kind === "call" && next.action === "capture")
    return stopped("continue", {
      reason: "not-captured",
      detail: "The retry needs the reviewed capture.",
      next: resumeWith(worktree),
    });
  return stopped(
    "continue",
    unverifiedCheck("The retry needs an accepted review."),
  );
}

const MAX_STEPS = 20;

export const boundedNext = <T extends Next>(
  next: T,
  steps: readonly Record<string, unknown>[],
  worktree: string,
): T | Stop => {
  if (next.kind !== "call") return next;
  if (steps.length >= MAX_STEPS) {
    return {
      kind: "stop",
      reason: "step-limit",
      detail: `Stopped after ${MAX_STEPS} steps before ${next.action}.`,
      next: guide("ask", "continue-approved", ["resume", worktree]),
    };
  }
  if (next.action === steps.at(-1)?.action) {
    return {
      kind: "stop",
      reason: "no-progress",
      next: guide("report", "no-progress"),
      detail: `${next.action} succeeded without advancing launch.json, and the next step would call ${next.action} again.`,
    };
  }
  return next;
};

function afterStep(
  action: StepAction | "finalize",
  result: Result,
): "advance" | "stop" | "blocked" {
  if (result.ok) return "advance";
  if (action === "continue") {
    if (result.reason === "check-failed" && result.round === undefined)
      return "blocked";
    return result.reason === "nothing-to-continue" ? "advance" : "stop";
  }
  if (action === "capture" || action === "review") return "stop";
  return result.reason === "check-failed" ? "advance" : "stop";
}

export type RoundResult = Result & {
  target?: Accepted;
  summarize?: () => Result;
};

export const runRounds = async (
  call: WorktreeCall,
  runDir: string,
): Promise<RoundResult> => {
  const { worktree, model, effort } = call;
  let prepared = reviewedAt(worktree);
  if (
    prepared &&
    Object.entries(call.restrictions ?? {}).some(
      ([name, value]) => prepared?.stored[name] !== value,
    ) &&
    !recordProblem(worktree, prepared.stored)
  ) {
    writeLaunch(prepared.launchPath, {
      ...prepared.stored,
      ...call.restrictions,
    });
    prepared = reviewedAt(worktree);
  }
  const provider = providerOf(call, prepared?.stored ?? {});
  if (typeof provider !== "string")
    return stopped("run", provider, runFields(call, prepared));
  const childCall: ChildCall = { worktree, model, effort, provider };
  const { progress, measure, record } = runLog(provider, runDir);
  const finish = (problem?: Problem): Result => {
    const fields = runFields(call, prepared, progress);
    if (problem) return stopped("run", problem, fields);
    return { action: "run", ok: true, ...fields };
  };

  const problemOf = (result: Result): Problem => ({
    reason: String(result.reason),
    detail: String(result.detail),
    next: result.next,
  });
  let pending: Isolation | undefined;
  const discard = async () => {
    if (!pending) return;
    pending.controller.abort();
    await pending.result;
    pending = undefined;
  };
  await using _cleanup = { [Symbol.asyncDispose]: discard };
  const begin = (...args: Parameters<typeof startIsolation>) => {
    pending = startIsolation(...args);
  };
  let finalized = false;
  for (;;) {
    const next = boundedNext(
      nextOf(worktree, prepared, "run"),
      progress.steps,
      worktree,
    );
    if (next.kind === "done") return { ...finish(), target: next };
    if (next.kind === "stop") return finish(next);

    if (finalized && next.kind === "finalize")
      return finish(
        unverifiedCheck("Finalization did not produce a checked commit."),
      );
    finalized = next.kind === "finalize";
    if (
      pending &&
      (next.kind !== "finalize" ||
        pending.tree !== next.tree ||
        pending.n !== listOf(next.prepared.stored, "checks").length + 1 ||
        !isDeepStrictEqual(pending.command, next.command))
    )
      await discard();
    const { action, result, measured } =
      next.kind === "finalize"
        ? {
            action: next.kind,
            result: await finalize(next, pending),
            measured: null,
          }
        : await measure(next.action, () =>
            stepsByAction[next.action](childCall, begin),
          );
    prepared = reviewedAt(worktree);
    const decision = afterStep(action, result);
    if (decision === "blocked") return finish(problemOf(result));
    const problem = measured && record(action, result, measured);
    if (problem) return finish(problem);
    if (decision === "stop") return finish(problemOf(result));
  }
};
