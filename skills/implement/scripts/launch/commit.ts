import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createTempDir, removeTempDir } from "../../../_lib/sweep-temp-dirs.ts";
import {
  nonEmpty,
  objectOf,
  oneLine,
  outputOf,
  runQuiet,
} from "../../../_lib/repository.ts";
import { git, treeMatches } from "../../../_lib/gate.ts";
import { type Launch } from "./state.ts";
import { type Problem, resumeWith } from "./recovery.ts";

const publishedCommitOf = (stored: Record<string, unknown>): string | null => {
  const published = objectOf(stored.publication)?.commit;
  return nonEmpty(published) ? published : null;
};

export const commitOntoOf = (
  stored: Record<string, unknown>,
  { base }: Launch,
): string => publishedCommitOf(stored) ?? base;

export const uncommittedOf = (
  worktree: string,
): string | { unreadable: string } => {
  const status = spawnSync("git", ["status", "--porcelain"], {
    cwd: worktree,
    encoding: "utf8",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  if (status.status !== 0) return { unreadable: outputOf(status) };
  return status.stdout.trim();
};

export const commitAll = (
  worktree: string,
  onto: string,
  message: string,
  expectedTree: string,
  expectedHead: string,
): Problem | null => {
  const failed = (detail: string): Problem => ({
    reason: "commit-failed",
    next: resumeWith(worktree, "commit-retry"),
    detail,
  });
  const resolve = (...args: string[]) =>
    git(["rev-parse", "--path-format=absolute", ...args], worktree);
  const [head, ref, ...paths] =
    resolve(
      "HEAD",
      "--symbolic-full-name",
      "HEAD",
      "--git-path",
      "index",
      "--git-common-dir",
    )?.split("\n") ?? [];
  if (!head || !ref || describeHead(head, ref) !== expectedHead)
    return failed("HEAD changed before commit.");
  const [index, common] =
    paths.length === 2
      ? paths
      : [resolve("--git-path", "index"), resolve("--git-common-dir")];
  if (!index) return failed("Cannot locate the worktree index.");
  if (!common) return failed("Cannot locate Git's common directory.");
  const lock = index + ".lock";
  let locked = false;
  try {
    writeFileSync(lock, "", { flag: "wx" });
    locked = true;
    copyFileSync(index, lock);
    const { atime, mtimeMs } = statSync(index);
    utimesSync(lock, atime, Math.floor(mtimeMs) / 1000);
    const env = { ...process.env, GIT_INDEX_FILE: lock };
    const staged = spawnSync("git", ["add", "-A"], {
      cwd: worktree,
      encoding: "utf8",
      env,
    });
    if (staged.status !== 0) return failed(outputOf(staged));
    const prior = runQuiet(
      "git",
      ["diff", "--cached", "--quiet", "--ignore-submodules=none", head, "--"],
      worktree,
    );
    if (prior.status !== 0 && prior.status !== 1)
      return failed(outputOf(prior));
    const alreadyStaged =
      prior.status === 1 &&
      runQuiet(
        "git",
        [
          "diff",
          "--cached",
          "--quiet",
          "--ignore-submodules=none",
          expectedTree,
          "--",
        ],
        worktree,
      ).status === 0;
    if (
      git(["write-tree"], worktree, env) !== expectedTree ||
      !treeMatches(worktree, expectedTree)
    )
      return {
        reason: "tree-changed",
        detail: "The working tree or staged tree changed before commit.",
        next: resumeWith(worktree),
      };
    if (prior.status === 0 || alreadyStaged) {
      renameSync(lock, index);
      locked = false;
    }
    using scope = new DisposableStack();
    const scratch = scope.adopt(createTempDir("launch-commit-"), removeTempDir);
    writeFileSync(join(scratch, "HEAD"), onto + "\n");
    const candidate = {
      ...process.env,
      GIT_DIR: scratch,
      GIT_COMMON_DIR: common,
      GIT_WORK_TREE: worktree,
      GIT_INDEX_FILE: locked ? lock : index,
    };
    const ran = spawnSync("git", ["commit", "-m", message], {
      cwd: worktree,
      encoding: "utf8",
      env: candidate,
    });
    if (ran.status !== 0) return failed(outputOf(ran));
    const [oid, committedTree] =
      git(["rev-parse", "HEAD", "HEAD^{tree}"], worktree, candidate)?.split(
        "\n",
      ) ?? [];
    if (
      !oid ||
      committedTree !== expectedTree ||
      !treeMatches(worktree, expectedTree)
    )
      return {
        reason: "tree-changed",
        detail: "Committed tree differs from the checked tree.",
        next: resumeWith(worktree),
      };
    if (headOf(worktree) !== expectedHead)
      return failed("HEAD changed during commit.");
    const update = runQuiet(
      "git",
      [
        "update-ref",
        "--no-deref",
        "-m",
        "launch: checked commit",
        ref,
        oid,
        head,
      ],
      worktree,
    );
    if (update.status !== 0) return failed(outputOf(update));

    if (locked) {
      renameSync(lock, index);
      locked = false;
    }
  } catch (error) {
    return failed(String(error));
  } finally {
    if (locked) rmSync(lock, { force: true });
  }
  return null;
};

export type WorktreeState =
  | { done: true; head: string; tree: string }
  | {
      done: false;
      unreadable: boolean;
      detail: string;
      dirty?: true;
      restackOnto?: string;
    };

export function unfinishedWork(
  state: WorktreeState,
  stored: Record<string, unknown>,
  tree: string | null,
) {
  if (state.done || state.restackOnto) return null;
  if (state.dirty && tree && objectOf(stored.integration)?.tree === tree)
    return null;
  return state;
}

const unreadableOf = (worktree: string, output: string): WorktreeState => ({
  done: false,
  unreadable: true,
  detail: `git could not read the state of the worktree ${worktree}: ${output}`,
});

export const worktreeStateOf = (
  worktree: string,
  stored: Record<string, unknown>,
  launch: Launch,
): WorktreeState => {
  const uncommitted = uncommittedOf(worktree);
  if (typeof uncommitted !== "string")
    return unreadableOf(worktree, uncommitted.unreadable);
  if (uncommitted !== "") {
    return {
      done: false,
      unreadable: false,
      dirty: true,
      detail: `The worktree ${worktree} has uncommitted changes: ${oneLine(uncommitted)}`,
    };
  }
  const listed = runQuiet(
    "git",
    ["rev-list", "-n", "1", "--no-commit-header", "--format=%H %T %P", "HEAD"],
    worktree,
  );
  if (listed.status !== 0) return unreadableOf(worktree, outputOf(listed));
  const [head, tree, ...parents] = listed.stdout.trim().split(/\s+/);
  if (!head || !tree)
    return unreadableOf(
      worktree,
      `git rev-list printed no commit or tree for HEAD: ${outputOf(listed)}`,
    );
  const published = publishedCommitOf(stored);
  const onto = published ?? launch.base;
  if (head === published || (parents.length === 1 && parents[0] === onto))
    return { done: true, head, tree };
  const detail =
    head === onto
      ? `HEAD of the worktree ${worktree} is ${head}, the commit to stack the change on, so the change is not committed.`
      : `HEAD of the worktree ${worktree} is ${head}, which is neither the commit to stack the change on (${onto}) nor a single commit on top of it.`;
  return {
    done: false,
    unreadable: false,
    detail,
    restackOnto: head === onto ? undefined : onto,
  };
};

export const notDoneOf = (
  worktree: string,
  state: Extract<WorktreeState, { done: false }>,
  canContinue = true,
): Problem => ({
  reason: "not-done",
  detail: state.detail,
  next: canContinue && !state.unreadable ? resumeWith(worktree) : undefined,
});

export const headOf = (root: string): string | null => {
  const result = git(
    ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD", "--"],
    root,
  );
  const match = result?.match(
    /^([0-9a-f]{40}|[0-9a-f]{64})\n(HEAD|refs\/[^\n]+)\n--$/,
  );
  if (!match) return null;
  const [, commit, branch] = match;
  return describeHead(commit, branch);
};

function describeHead(commit: string, branch: string) {
  return `${commit} on ${branch === "HEAD" ? "a detached HEAD" : branch}`;
}
