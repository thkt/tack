import { passedIntegration } from "./verification/independent.ts";
import { reviewedAt } from "./review/decisions.ts";
import { StageTiming } from "./stage-timing.ts";
import { appendFileSync } from "node:fs";

import {
  SIDES,
  type Provider,
  type Prepared,
  type WorktreeState,
  type SavedWork,
  notPrepared,
  unverifiedCheck,
  lastOf,
  objectOf,
  implementStateOf,
  pendingWork,
  finishedSessionOf,
  worktreeStateOf,
  recoverWith,
  resumeWith,
  type ChildCall,
  type Result,
  type Problem,
  type WorktreeCall,
  guide,
  writeLaunch,
  providerOf,
  stopped,
} from "./launch-state.ts";
import {
  runProgress,
  combinedCharges,
  type Charges,
  chargesFor,
  totalsAfter,
  stepUsage,
  reviewTotalReader,
  warningOf,
} from "./usage.ts";
import {
  type CurrentReview,
  reviewPlan,
  convergenceStop,
  recordProblem,
} from "./review/history.ts";
import { treeHash } from "../../_lib/gate_record.ts";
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
  passedCheckFor,
  needsIsolation,
} from "./check.ts";
import {
  runFields,
  implement,
  review,
  repair,
  reread,
  continueWork,
  rejoin,
  agreedTextOf,
  needsReread,
} from "./actions.ts";
const resumedFields = ["round", "changed", "cost_usd", "usage", "duration_ms"];
const stepsByAction = {
  integrate: { run: rejoin, fields: [] },
  implement: {
    run: implement,
    fields: ["cost_usd", "usage", "duration_ms", "resumed"],
  },
  reread: { run: reread, fields: resumedFields },
  repair: { run: repair, fields: resumedFields },
  review: {
    run: review,
    fields: ["round", "verdict", "cost_usd", "usage"],
  },
  continue: {
    run: (call: WorktreeCall) => continueWork(call, "run"),
    fields: resumedFields,
  },
  capture: {
    run: capture,
    fields: ["decision", "n"],
  },
};

type StepAction = keyof typeof stepsByAction;
interface Stop extends Problem {
  kind: "stop";
}
type Action = { kind: "call"; action: StepAction } | Stop;
export type Next = Action | { kind: "done" };

const reviewOrContinue = (
  worktree: string,
  prepared: Prepared,
  tree: string | null,
  state: WorktreeState,
  capture?: ReturnType<typeof captureStateOf>,
): Action => {
  const last = lastOf(prepared.stored, "continues");
  if (!state.done) {
    if (state.unreadable)
      return { kind: "stop", reason: "not-done", detail: state.detail };
    if (last?.done === false && last.tree === tree) {
      return {
        kind: "stop",
        reason: "not-done",
        detail: `continue round ${String(last.round)} ended with the change still not committed onto its target commit, and the working tree has not changed since.`,
        next: recoverWith(worktree, "continue", "retry-approved"),
      };
    }
    return { kind: "call", action: "continue" };
  }
  const plan =
    capture ?? (tree === null ? null : captureStateOf(prepared, tree));
  return {
    kind: "call",
    action: plan?.decision === "execute" ? "capture" : "review",
  };
};

export function resumePlan(prepared: SavedWork): Action | null {
  const { stored } = prepared;
  if (implementStateOf(stored) !== "finished")
    return { kind: "call", action: "implement" };
  if (needsReread(prepared)) return { kind: "call", action: "reread" };
  const turn = pendingWork(prepared).turn?.round;
  if (turn) return { kind: "call", action: turn.action };
  return null;
}

interface Accepted {
  kind: "done";
  review: CurrentReview;
  state: WorktreeState;
  shot: ReusedCapture | null;
  agreement: IssueText;
}

export const nextOf = (
  worktree: string,
  prepared: Prepared | null,
  running = false,
  purpose: PublicationPurpose | undefined = running ? undefined : "inspect",
): Action | Accepted => {
  if (prepared === null) return { kind: "stop", ...notPrepared(worktree) };
  const { gate, stored, launch } = prepared;
  const problem = recordProblem(gate.root, stored);
  if (problem) return { kind: "stop", ...problem };
  const resume = resumePlan(prepared);
  if (resume) return resume;
  const failed = failedCheckOf(stored);
  if (failed !== null) {
    if (
      running &&
      ((!failed.joined && failed.timed_out) ||
        failed.action === "continue" ||
        (!failed.joined && checkCommandOf(worktree) === null))
    ) {
      return { kind: "stop", ...checkFailure(worktree, failed) };
    }
    return { kind: "call", action: "continue" };
  }
  const lastCheck = lastOf(stored, "checks");
  if (needsIsolation(lastCheck)) {
    if (
      running &&
      typeof lastCheck?.tree === "string" &&
      checkCommandOf(worktree) &&
      treeHash(gate.root) === lastCheck.tree
    )
      return { kind: "call", action: "integrate" };
    return {
      kind: "stop",
      ...unverifiedCheck("No isolated check for the reviewed tree."),
    };
  }
  const tree = treeHash(gate.root);
  const state = worktreeStateOf(worktree, stored, launch);
  const nextReview = (capture?: ReturnType<typeof captureStateOf>) =>
    reviewOrContinue(worktree, prepared, tree, state, capture);
  if (state.done && !passedIntegration(stored, finishedSessionOf(stored), tree))
    return { kind: "call", action: "integrate" };
  const plan = reviewPlan(stored, launch.issue_digest, tree);
  switch (plan.kind) {
    case "refresh": {
      const refresh = nextReview();
      return !plan.repairing &&
        refresh.kind === "call" &&
        refresh.action === "continue"
        ? { kind: "stop", ...plan.pending }
        : refresh;
    }
    case "stop":
      return { kind: "stop", ...plan.pending };
    case "review":
      return nextReview();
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
    return nextReview(capture);
  }
  const shot = capture.decision === "reused" ? capture : null;
  if (shot && shot.n !== current.capture) return nextReview(capture);
  const agreement = agreedTextOf(
    launch,
    worktree,
    purpose === "inspect" ? "inspect" : undefined,
  );
  if ("reason" in agreement) return { kind: "stop", ...agreement };
  if (launch.check_required && !passedCheckFor(lastCheck, plan.tree)) {
    return {
      kind: "stop",
      ...unverifiedCheck("No passing local check for the reviewed tree."),
    };
  }
  return {
    kind: "done",
    review: current,
    state,
    shot,
    agreement,
  };
};

const stepOf = (
  provider: Provider,
  action: StepAction,
  result: Result,
): Record<string, unknown> => {
  const names = ["action", "ok", ...stepsByAction[action].fields, "reason"];
  const step = Object.fromEntries(
    names
      .filter((name) => result[name] !== undefined)
      .map((name) => [name, result[name]]),
  );
  if (action !== "review") return step;
  if (Array.isArray(result.required))
    step.required_keys = result.required.map(
      (entry: unknown) => objectOf(entry)?.key,
    );
  const reviews = objectOf(result.reviews);
  if (!reviews) return step;
  const charges = combinedCharges(
    provider,
    ...SIDES.map((side) => objectOf(reviews[side])),
  );
  return { ...step, ...charges };
};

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
  action: StepAction,
  result: Result,
): "advance" | "stop" | "blocked" {
  if (result.ok) return "advance";
  switch (action) {
    case "continue":
      if (result.reason === "check-failed" && result.round === undefined)
        return "blocked";
      return result.reason === "nothing-to-continue" ? "advance" : "stop";
    case "capture":
      return result.reason === "not-done" ? "advance" : "stop";
    case "review":
      return "stop";
    case "implement":
    case "integrate":
    case "repair":
    case "reread":
      return result.reason === "check-failed" ? "advance" : "stop";
  }
}

export type PublicationPurpose = "inspect" | "publish" | "recover" | "repair";
export interface ReviewedChange {
  prepared: Prepared;
  head: string;
  tree: string;
  review: Accepted["review"];
  shot: Accepted["shot"];
  agreement: Accepted["agreement"];
}
export const publicationDisabled = (): Problem => ({
  reason: "no-publish",
  detail: "Publication disabled for this worktree.",
  next: guide("report", "local-only"),
});

export const reviewedChangeOf = (
  worktree: string,
  purpose: PublicationPurpose,
): ReviewedChange | Problem => {
  const prepared = reviewedAt(worktree);
  if (prepared === null) return notPrepared(worktree);
  if (prepared.launch.no_publish) return publicationDisabled();
  const next = nextOf(worktree, prepared, false, purpose);
  if (next.kind === "stop") return next;
  if (next.kind === "call") {
    const detail = `run would call ${next.action} next for ${worktree}, so the current working tree has no accepted review against the agreed Issue.`;
    return { reason: "not-accepted", next: resumeWith(worktree), detail };
  }
  return publicationTarget(worktree, prepared, next);
};

function publicationTarget(
  worktree: string,
  prepared: Prepared,
  next: Accepted,
): ReviewedChange | Problem {
  const { state, review, shot, agreement } = next;
  if (!state.done) return { reason: "not-done", detail: state.detail };
  const { head, tree } = state;

  if (tree !== review.tree) {
    const detail = `Commit ${head} in ${worktree} does not match the reviewed tree ${String(review.tree)}.`;
    return { reason: "commit-mismatch", detail };
  }
  if (!shot && review.capture !== undefined)
    return {
      reason: "not-captured",
      next: resumeWith(worktree),
      detail: "The reviewed capture is missing.",
    };
  return { prepared, head, tree, review, shot, agreement };
}

export type RoundResult = Result & { target?: ReviewedChange | Problem };

export const runRounds = async (
  call: WorktreeCall,
  progressPath?: string,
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
  const progress = runProgress(provider);
  const reviewTotal = reviewTotalReader();
  const finish = (problem?: Problem): Result => {
    const fields = runFields(call, prepared, progress);
    if (problem) return stopped("run", problem, fields);
    return { action: "run", ok: true, ...fields };
  };

  for (;;) {
    const next = boundedNext(
      nextOf(worktree, prepared, true),
      progress.steps,
      worktree,
    );
    if (next.kind === "done")
      return {
        ...finish(),
        target:
          prepared && !prepared.launch.no_publish
            ? publicationTarget(worktree, prepared, next)
            : undefined,
      };
    if (next.kind === "stop") return finish(next);
    const { run } = stepsByAction[next.action];
    const measured: Charges = {};
    const interrupted = (code: number) => {
      if (
        code !== 143 ||
        !progressPath ||
        (!measured.usage && measured.cost_usd === undefined)
      )
        return;
      const total = totalsAfter(progress, measured);
      try {
        appendFileSync(
          progressPath,
          JSON.stringify({ action: next.action, interrupted: true, ...total }) +
            "\n",
        );
      } catch {}
    };
    process.once("exit", interrupted);
    const execute = () => run(childCall);
    const result = await stepUsage
      .run(measured, async () =>
        prepared && progressPath
          ? new StageTiming(prepared.gate.dir).run(
              `step-${next.action}`,
              execute,
              (value) => value.ok,
            )
          : execute(),
      )
      .finally(() => process.off("exit", interrupted));
    prepared = reviewedAt(worktree);
    const failure = () =>
      finish({
        reason: String(result.reason),
        detail: String(result.detail),
        next: result.next,
      });
    const decision = afterStep(next.action, result);
    if (decision === "blocked") return failure();

    const step = chargesFor(
      next.action,
      stepOf(provider, next.action, result),
      measured,
    );
    progress.steps.push(step);
    const total = totalsAfter(progress, step);
    if (total.total_usage) progress.usage = total.total_usage;
    else progress.cost_usd = total.total_cost_usd;
    const warning = prepared && warningOf(reviewTotal(prepared.gate.dir));
    const line = `${JSON.stringify({ ...step, ...total, ...(warning && { warning }) })}\n`;
    process.stderr.write(line);
    if (progressPath) {
      try {
        appendFileSync(progressPath, line);
      } catch (error) {
        return finish({ reason: "log-failed", detail: String(error) });
      }
    }
    if (decision === "stop") return failure();
  }
};
