import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { git } from "../../_lib/gate_record.ts";

export const exactRoot = (directory: string): string | null => {
  try {
    const root = git(["rev-parse", "--show-toplevel"], directory);
    return root && realpathSync(root) === realpathSync(directory) ? root : null;
  } catch {
    return null;
  }
};

export const workspacePaths = (repo: string, issue: number) => [
  join(dirname(repo), `${basename(repo)}-worktrees`, `implement-${issue}`),
  join(repo, ".claude", "worktrees", `implement-${issue}`),
];

export const workspaceOf = (repo: string, issue: number): string | null => {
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
    const common = (directory: string) =>
      git(
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        directory,
      );
    const source = common(repo);
    if (!source || exactRoot(path) !== path || common(path) !== source)
      return null;
  }
  return path;
};

export const sourceOf = (worktree: string): string => {
  const parent = dirname(resolve(worktree));
  return basename(parent).endsWith("-worktrees")
    ? join(dirname(parent), basename(parent).slice(0, -"-worktrees".length))
    : resolve(worktree, "../../..");
};
