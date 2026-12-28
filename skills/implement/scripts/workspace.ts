import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { gitLocation } from "../../_lib/gate_record.ts";

function location(directory: string) {
  try {
    const result = gitLocation(directory, "--git-common-dir");
    return result && realpathSync(result.root) === realpathSync(directory)
      ? result
      : null;
  } catch {
    return null;
  }
}

export const exactRoot = (directory: string) =>
  location(directory)?.root ?? null;

export const workspaceOf = (
  repo: string,
  issue: number,
  mode: "prepare" | "resume" = "prepare",
): string | null => {
  const path = join(
    dirname(repo),
    `${basename(repo)}-worktrees`,
    `implement-${issue}`,
  );
  const parent = dirname(path);
  try {
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    if (stat && realpathSync(parent) !== parent) return null;
    if (!stat?.isDirectory() || !lstatSync(path, { throwIfNoEntry: false }))
      return mode === "prepare" ? path : null;
  } catch {
    return null;
  }
  const source = location(repo);
  if (!source) return null;
  const target = location(path);
  return target?.root === path && target.dir === source.dir ? path : null;
};

export const sourceOf = (worktree: string): string | null => {
  const parent = dirname(resolve(worktree));
  return basename(parent).endsWith("-worktrees")
    ? join(dirname(parent), basename(parent).slice(0, -"-worktrees".length))
    : null;
};
