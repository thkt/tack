import { StageTiming } from "./stage-timing.ts";
import { appendFileSync } from "node:fs";

import {
  SIDES,
  type Provider,
  type Prepared,
  type DesignInspection,
  type WorktreeState,
  type SavedWork,
  notPrepared,
  failedStep,
  unverifiedCheck,
  lastOf,
  listOf,
  objectOf,
  implementStateOf,
  pendingWork,
  finishedSessionOf,
  passedIntegration,
  worktreeStateOf,
  recoverWith,
  resumeWith,
  type ChildCall,
  type Result,
  type Problem,
  type WorktreeCall,
  guide,
  preparedAt,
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
  reviewPlan,
  convergenceStop,
  recordProblem,
} from "./review-history.ts";
import { treeHash } from "../../_lib/gate_record.ts";
import { pendingProblem } from "./decisions.ts";
import { capture, captureStateOf } from "./capture.ts";
import {
  checkCommandOf,
  checkFailure,
  failedCheckOf,
  passedCheckFor,
} from "./check.ts";
import {
  runFields,
  implement,
  review,
  repair,
  reread,
  continueWork,
  rejoin,
  issueChange,
  needsReread,
} from "./turns.ts";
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
    fields: ["round", "verdict", "required_keys", "cost_usd", "usage"],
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
export type Next =
  { kind: "call"; action: StepAction } | { kind: "done" } | Stop;

const requiredKeysOf = (record: unknown): unknown[] => {
  return listOf(objectOf(record) ?? {}, "required").map(
    (entry) => objectOf(entry)?.key,
  );
};

const reviewOrContinue = (
  worktree: string,
  prepared: Prepared,
  tree: string | null,
  state: WorktreeState,
  capture?: ReturnType<typeof captureStateOf>,
): Next => {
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
  if (plan?.decision !== "execute") return { kind: "call", action: "review" };
  const { failed } = plan;
  if (failed === null) return { kind: "call", action: "capture" };
  if (last?.capture === failed.n) {
    return {
      kind: "stop",
      ...failedStep(
        worktree,
        `Capture ${String(failed.n)} failed on the working tree ${String(failed.tree)}, and the implementing session changed nothing after it (last_capture.log_tail).`,
        "capture-failed",
        "capture",
      ),
    };
  }
  return { kind: "call", action: "continue" };
};

export function resumePlan(prepared: SavedWork): Next | null {
  const { stored } = prepared;
  if (implementStateOf(stored) !== "finished")
    return { kind: "call", action: "implement" };
  if (needsReread(prepared)) return { kind: "call", action: "reread" };
  const disputed = objectOf(objectOf(stored.trial)?.pending);
  if (disputed) return { kind: "stop", ...pendingProblem([disputed])! };
  if (stored.trial) return { kind: "call", action: "repair" };
  const turn = pendingWork(prepared).turn?.round;
  if (turn) return { kind: "call", action: turn.action };
  return null;
}

export const nextOf = (
  worktree: string,
  prepared: Prepared | null,
  running = false,
  inspect: boolean | DesignInspection = !running,
): Next => {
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
      (failed.timed_out ||
        failed.action === "continue" ||
        (!failed.joined && checkCommandOf(worktree) === null))
    ) {
      return { kind: "stop", ...checkFailure(worktree, failed) };
    }
    return { kind: "call", action: "continue" };
  }
  const tree = treeHash(gate.root);
  const state = stored.verification
    ? worktreeStateOf(worktree, stored, launch)
    : undefined;
  const nextReview = (capture?: ReturnType<typeof captureStateOf>) =>
    reviewOrContinue(
      worktree,
      prepared,
      tree,
      state ?? worktreeStateOf(worktree, stored, launch),
      capture,
    );
  if (
    state?.done &&
    !passedIntegration(stored, finishedSessionOf(stored), tree)
  )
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
        (plan.current.repairable.length
          ? convergenceStop(worktree, stored, plan.current)
          : null) ?? { kind: "call", action: "repair" }
      );
  }
  const { current } = plan;
  const capture = captureStateOf(prepared, plan.tree);
  if (!running && capture.decision === "execute" && capture.invalid)
    return {
      kind: "stop",
      reason: "invalid-capture",
      next: resumeWith(worktree, "media-recapture"),
      detail: capture.invalid,
    };
  if (
    capture.decision === "execute" ||
    (capture.decision === "reused" && capture.n !== current.capture)
  )
    return nextReview(capture);
  const changed = issueChange(
    launch,
    worktree,
    typeof inspect === "object" ? inspect : inspect ? "inspect" : undefined,
  );
  if (changed) return { kind: "stop", ...changed };
  if (
    launch.check_required &&
    !passedCheckFor(lastOf(stored, "checks"), plan.tree)
  ) {
    return {
      kind: "stop",
      ...unverifiedCheck("No passing local check for the reviewed tree."),
    };
  }
  return { kind: "done" };
};

const stepOf = (
  provider: Provider,
  action: StepAction,
  result: Result,
): Record<string, unknown> => {
  const reviews = objectOf(result.reviews);
  const fields: Record<string, unknown> =
    action === "review"
      ? {
          ...result,
          required_keys: Array.isArray(result.required)
            ? requiredKeysOf(result)
            : undefined,
          ...(reviews === null
            ? {}
            : combinedCharges(
                provider,
                ...SIDES.map((side) => objectOf(reviews[side])),
              )),
        }
      : result;
  const names = ["action", "ok", ...stepsByAction[action].fields, "reason"];
  return Object.fromEntries(
    names
      .filter((name) => fields[name] !== undefined)
      .map((name) => [name, fields[name]]),
  );
};

const MAX_STEPS = 20;

export const boundedNext = (
  next: Next,
  steps: readonly Record<string, unknown>[],
  worktree: string,
): Next => {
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
      return result.reason === "capture-failed" || result.reason === "not-done"
        ? "advance"
        : "stop";
    case "review":
      return "stop";
    case "implement":
    case "integrate":
    case "repair":
    case "reread":
      return result.reason === "check-failed" ? "advance" : "stop";
  }
}

export const runRounds = async (
  call: WorktreeCall,
  progressPath?: string,
): Promise<Result> => {
  const { worktree, model, effort } = call;
  let prepared = preparedAt(worktree);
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
    prepared = preparedAt(worktree);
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
    if (next.kind === "done") return finish();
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
    prepared = preparedAt(worktree);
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
      prepared?.stored.verification !== undefined,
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
