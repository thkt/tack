import {
  execute,
  gateDirOf,
  preflight,
  start,
  prepareWorktree,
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
}
export type LaunchStep =
  | WorktreeStep
  | { action: "preflight"; repo: string }
  | PrepareStep
  | { action: "verification"; repo: string; issue: number };

export function exercise(input: LaunchStep) {
  return execute(async () => {
    if ("repo" in input) {
      if (input.action === "verification") {
        const { issue, repo } = input;
        const started = start([String(issue), "--repo", repo, "--no-publish"]);
        if (!started || "ok" in started) return started;
        const { plan } = started;
        const prepared = prepareWorktree(
          {
            issue,
            repo,
            base: String(plan.base),
            restrictions: { no_publish: true },
          },
          started,
        );
        return prepared.ok ? plan : prepared;
      }
      return input.action === "preflight"
        ? preflight(input.repo)
        : prepareWorktree(input);
    }
    const { action } = input;
    const dir = gateDirOf(input.worktree);
    if (!dir) return steps[action](input);
    return withLock(action, input, dir, () =>
      action === "run" ? runLogged(input, dir) : steps[action](input),
    );
  }, input.action === "run");
}

if (import.meta.main)
  process.exitCode = await exercise(JSON.parse(process.argv[2]));
