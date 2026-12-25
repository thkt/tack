import {
  execute,
  gateDirOf,
  preflight,
  prepare,
  type PrepareCall,
  runLogged,
  withLock,
} from "../scripts/launch.ts";
import type { Result, WorktreeCall } from "../scripts/launch-state.ts";
import {
  implement,
  review,
  repair,
  reread,
  continueWork,
  inspect,
} from "../scripts/turns.ts";
import {
  agree,
  body,
  publish,
  publishable,
  published,
  ready,
} from "../scripts/publish.ts";
import { capture } from "../scripts/capture.ts";

const steps = {
  implement,
  review,
  repair,
  reread,
  continue: continueWork,
  inspect,
  run: async (call: WorktreeCall) =>
    (await import("../scripts/rounds.ts")).runRounds(call),
  agree,
  body,
  publish,
  publishable,
  published,
  ready,
  capture,
} satisfies Record<string, (call: WorktreeCall) => Result | Promise<Result>>;

export type PrepareOptions = Partial<Omit<PrepareStep, "action">>;
export interface WorktreeStep extends Partial<WorktreeCall> {
  action: keyof typeof steps;
  worktree: string;
}
interface PrepareStep extends PrepareCall {
  action: "prepare";
  expected?: Parameters<typeof prepare>[1];
}
export type LaunchStep =
  WorktreeStep | { action: "preflight"; repo: string } | PrepareStep;

export function exercise(input: LaunchStep) {
  return execute(async () => {
    if ("repo" in input) {
      return input.action === "preflight"
        ? preflight(input.repo)
        : prepare(input, input.expected);
    }
    const { action } = input;
    const call = input;
    const dir = gateDirOf(call.worktree);
    if (!dir) return steps[action](call);
    return withLock(action, call, dir, () =>
      action === "run" ? runLogged(call, dir) : steps[action](call),
    );
  }, input.action === "run");
}

if (import.meta.main)
  process.exitCode = await exercise(JSON.parse(process.argv[2]));
