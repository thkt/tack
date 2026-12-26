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

function occupied(path: string) {
  try {
    return !!lstatSync(path, { throwIfNoEntry: false });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOTDIR";
  }
}

function newWorkspace(path: string) {
  const parent = dirname(path);
  try {
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    return stat && realpathSync(parent) !== parent ? null : path;
  } catch {
    return null;
  }
}

export const workspacePaths = (repo: string, issue: number) => [
  join(dirname(repo), `${basename(repo)}-worktrees`, `implement-${issue}`),
  join(repo, ".claude", "worktrees", `implement-${issue}`),
];

export const workspaceOf = (
  repo: string,
  issue: number,
  mode: "prepare" | "resume" = "prepare",
): string | null => {
  const paths = workspacePaths(repo, issue);
  const existing = paths.filter(occupied);
  if (!existing.length)
    return mode === "prepare" ? newWorkspace(paths[0]) : null;
  if (existing.length > 1) return null;

  const source = location(repo);
  if (!source) return null;
  const [path] = existing;
  const target = location(path);
  return target?.root === path && target.dir === source.dir ? path : null;
};

export const sourceOf = (worktree: string): string => {
  const parent = dirname(resolve(worktree));
  return basename(parent).endsWith("-worktrees")
    ? join(dirname(parent), basename(parent).slice(0, -"-worktrees".length))
    : resolve(worktree, "../../..");
};
