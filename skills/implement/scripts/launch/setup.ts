import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { runnerOf } from "../../../_lib/repository.ts";

export const runShown = (
  file: string,
  args: string[],
  cwd: string,
): SpawnSyncReturns<Buffer> =>
  spawnSync(file, args, { cwd, stdio: ["ignore", 2, 2] });

export const exitOf = (run: SpawnSyncReturns<Buffer>): string =>
  `exited ${run.status ?? run.error?.message ?? run.signal}; its output is on stderr`;

export const fetchSubmodules = (worktree: string): string | null => {
  if (!existsSync(join(worktree, ".gitmodules"))) return null;
  const run = runShown(
    "git",
    ["submodule", "update", "--init", "--recursive"],
    worktree,
  );
  return run.status === 0
    ? null
    : `git submodule update --init --recursive ${exitOf(run)}`;
};

export const installDependencies = (
  worktree: string,
  runner = runnerOf(worktree),
): string | null => {
  if (runner === null) return null;
  const run = runShown(runner.file, runner.install, worktree);
  return run.status === 0
    ? null
    : `${[runner.file, ...runner.install].join(" ")} ${exitOf(run)}`;
};
