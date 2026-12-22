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
import { capture } from "../scripts/capture.ts";

const rounds = () => import("../scripts/rounds.ts");
const publication = () => import("../scripts/publish.ts");

const steps = {
  implement: async (call) => (await rounds()).implement(call),
  review: async (call) => (await rounds()).review(call),
  repair: async (call) => (await rounds()).repair(call),
  reread: async (call) => (await rounds()).reread(call),
  continue: async (call) => (await rounds()).continueWork(call),
  inspect: async (call) => (await rounds()).inspect(call),
  run: async (call) => (await rounds()).runRounds(call),
  agree: async (call) => (await publication()).agree(call),
  body: async (call) => (await publication()).body(call),
  publish: async (call) => (await publication()).publish(call),
  publishable: async (call) => (await publication()).publishable(call),
  published: async (call) => (await publication()).published(call),
  ready: async (call) => (await publication()).ready(call),
  capture,
} satisfies Record<string, (call: WorktreeCall) => Promise<Result>>;

export type PrepareOptions = Partial<PrepareCall>;
export interface WorktreeStep extends Partial<WorktreeCall> {
  action: keyof typeof steps;
  worktree: string;
}
interface PrepareStep extends PrepareCall {
  action: "prepare";
}
export type LaunchStep =
  WorktreeStep | { action: "preflight"; repo: string } | PrepareStep;

export function exercise(input: LaunchStep) {
  return execute(async () => {
    if ("repo" in input) {
      return input.action === "preflight"
        ? preflight(input.repo)
        : prepare(input);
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
