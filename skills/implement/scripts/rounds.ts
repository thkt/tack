import { appendFileSync } from "node:fs";
import { addUsage, countOf } from "./codex-child.ts";
import {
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
import { reviewTotalReader, warningOf } from "./usage.ts";
import { recordProblem } from "./review-history.ts";
import {
  type Next,
  nextOf,
  runFields,
  runProgress,
  stepOf,
  stepsByAction,
} from "./turns.ts";
const MAX_STEPS = 20;

export const boundedNext = (
  next: Next,
  steps: readonly Record<string, unknown>[],
  worktree: string,
): Next => {
  if (next.kind !== "call") return next;
  if (steps.length >= MAX_STEPS) {
    const detail = `Stopped after ${MAX_STEPS} steps before ${next.action}.`;
    return {
      kind: "stop",
      reason: "step-limit",
      detail,
      next: guide("ask", "進捗と残作業を人に示し、続行の承認後だけ再開する。", [
        "resume",
        worktree,
      ]),
    };
  }
  const previous = steps.at(-1)?.action;
  if (next.action === previous) {
    const detail = `${next.action} succeeded without advancing launch.json, and the next step would call ${next.action} again.`;
    return {
      kind: "stop",
      reason: "no-progress",
      next: guide("report", "launch_file を示し、同じ操作を繰り返さない。"),
      detail,
    };
  }
  return next;
};

export const runRounds = async (
  call: WorktreeCall,
  progressPath?: string,
): Promise<Result> => {
  const { worktree, model, effort } = call;
  let prepared = preparedAt(worktree);
  if (
    prepared &&
    Object.keys(call.restrictions ?? {}).length &&
    !recordProblem(worktree, prepared.stored)
  ) {
    writeLaunch(prepared.launchPath, {
      ...prepared.stored,
      ...call.restrictions,
    });
    prepared = preparedAt(worktree);
  }
  const stored = prepared?.stored ?? {};
  const provider = providerOf(call, stored);
  if (typeof provider !== "string")
    return stopped("run", provider, runFields(call, stored));
  const childCall: ChildCall = { worktree, model, effort, provider };
  const progress = runProgress(provider);
  const reviewTotal = reviewTotalReader();
  const finish = (problem?: Problem): Result => {
    const fields = runFields(call, prepared?.stored ?? {}, progress);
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
    const { run, advanceOn } = stepsByAction[next.action];
    const result = await run(childCall);
    prepared = preparedAt(worktree);
    const failure = () =>
      finish({
        reason: String(result.reason),
        detail: String(result.detail),
        next: result.next,
      });
    if (
      next.action === "continue" &&
      result.reason === "check-failed" &&
      result.round === undefined
    )
      return failure();

    const step = stepOf(provider, next.action, result);
    progress.steps.push(step);
    progress.cost_usd += countOf(step.cost_usd);
    if (progress.usage) progress.usage = addUsage(progress.usage, step.usage);
    const total = progress.usage
      ? { total_usage: progress.usage }
      : { total_cost_usd: progress.cost_usd };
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
    if (!result.ok && !advanceOn.some((reason) => reason === result.reason))
      return failure();
  }
};
