import { homedir } from "node:os";
import { existsSync, mkdirSync, lstatSync, realpathSync } from "node:fs";
import {
  gateLocation,
  treeMatches,
  git,
  LAUNCH_FILE,
  gitLocation,
} from "../../../_lib/gate.ts";
import {
  runShown,
  exitOf,
  fetchSubmodules,
  installDependencies,
} from "./setup.ts";
import { runnerOf } from "../../../_lib/repository.ts";
import {
  type Launch,
  type Restrictions,
  sha256,
  writeLaunch,
} from "./state.ts";
import { type Result, guide, type Problem, stopped } from "./recovery.ts";
import { sweepTempDirs } from "../../../_lib/sweep-temp-dirs.ts";
import { basename, dirname, join, resolve } from "node:path";

export function copyRoot(gateDir: string) {
  const home = process.env.HOME;
  const root = join(
    home?.startsWith("/") ? home : homedir(),
    ".local/share/tack/workspaces",
    sha256(gateDir),
  );
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return realpathSync(root);
}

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

export interface Plan {
  repo: string;
  issue: number;
  base: string;
  body: string;
  repository: string;
  baseBranch: string;
  branch: string;
  worktree: string;
  issueDigest: string;
}

const prepareStop = (issue: number, problem: Problem): Result =>
  stopped("prepare", problem, { issue });

const keepWorktree = guide("ask", "preserve-worktree");

const createWorktree = (
  { repo, issue, repository, branch, worktree, base }: Plan,
  restrictions: Restrictions,
): Result | null => {
  const inspectExisting = guide("start", "existing-worktree", [
    "start",
    `https://github.com/${repository}/issues/${issue}`,
    "--repo",
    repo,
    ...(restrictions.no_publish ? ["--no-publish"] : []),
  ]);
  if (
    git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo) !==
    null
  ) {
    return prepareStop(issue, {
      reason: "branch-exists",
      next: inspectExisting,
      detail: `The branch ${branch} already exists in ${repo}.`,
    });
  }
  if (existsSync(worktree))
    return prepareStop(issue, {
      reason: "worktree-exists",
      next: inspectExisting,
      detail: `${worktree} already exists.`,
    });
  const added = runShown(
    "git",
    ["-C", repo, "worktree", "add", "-b", branch, worktree, base],
    repo,
  );
  if (added.status === 0 && git(["rev-parse", "HEAD"], worktree) === base)
    return null;
  return prepareStop(issue, {
    reason: "worktree-failed",
    next: keepWorktree,
    detail: `git worktree add for ${branch} at ${worktree} ${exitOf(added)}.`,
  });
};

export const prepareWorktree = (
  plan: Plan,
  restrictions: Restrictions = {},
): Result => {
  sweepTempDirs();
  const failure = createWorktree(plan, restrictions);
  if (failure) return failure;
  const { issue, repository, baseBranch, base, branch, worktree, issueDigest } =
    plan;
  const kept = `The worktree ${worktree} and the branch ${branch} are left in place.`;
  const submoduleFailure = fetchSubmodules(worktree);
  if (submoduleFailure !== null)
    return prepareStop(issue, {
      reason: "submodule-failed",
      next: keepWorktree,
      detail: `${submoduleFailure}. ${kept}`,
    });
  const runner = runnerOf(worktree);
  const installFailure = installDependencies(worktree, runner);
  if (installFailure !== null || (runner && !treeMatches(worktree, base)))
    return prepareStop(issue, {
      reason: "install-failed",
      next: keepWorktree,
      detail: `${installFailure ?? "Cannot confirm a clean worktree after installation. Check git status and fix generated-file exclusions on the default branch if needed"}. ${kept} Confirm cleanup before removing either and restarting with start.`,
    });
  const gate = gateLocation(worktree);
  if (gate === null)
    return prepareStop(issue, {
      reason: "worktree-failed",
      next: keepWorktree,
      detail: `git could not locate the record directory of ${worktree}. ${kept}`,
    });
  mkdirSync(gate.dir, { recursive: true });
  const launch: Launch = {
    ...restrictions,
    issue,
    repository,
    branch,
    base,
    base_branch: baseBranch,
    issue_digest: issueDigest,
  };
  writeLaunch(join(gate.dir, LAUNCH_FILE), {
    ...launch,
    verification: { body: plan.body, base },
  });
  return {
    action: "prepare",
    ok: true,
    issue,
    branch,
    worktree,
    base,
    ...(restrictions.capture_required
      ? { capture_script: join(gate.dir, "capture.ts") }
      : {}),
  };
};
