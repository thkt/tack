import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { git, gitLocation } from "../../_lib/gate_record.ts";

function atRoot(directory: string, root: string | null) {
  return root && realpathSync(root) === realpathSync(directory);
}

export function exactRoot(directory: string): string | null {
  try {
    const root = git(["rev-parse", "--show-toplevel"], directory);
    return atRoot(directory, root) ? root : null;
  } catch {
    return null;
  }
}

function location(directory: string) {
  try {
    const result = gitLocation(directory, "--git-common-dir");
    return result && atRoot(directory, result.root) ? result : null;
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
  const existing = paths.filter((path) => {
    try {
      return lstatSync(path, { throwIfNoEntry: false });
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOTDIR";
    }
  });
  if (existing.length > 1) return null;
  const path = existing[0] ?? paths[0];
  if (!existing.length) {
    if (mode === "resume") return null;
    const parent = dirname(path);
    try {
      if (
        lstatSync(parent, { throwIfNoEntry: false }) &&
        realpathSync(parent) !== parent
      )
        return null;
    } catch {
      return null;
    }
  } else {
    const source = location(repo);
    if (!source) return null;
    const target = location(path);
    if (target?.root !== path || target.dir !== source.dir) return null;
  }
  return path;
};

export const sourceOf = (worktree: string): string => {
  const parent = dirname(resolve(worktree));
  return basename(parent).endsWith("-worktrees")
    ? join(dirname(parent), basename(parent).slice(0, -"-worktrees".length))
    : resolve(worktree, "../../..");
};
