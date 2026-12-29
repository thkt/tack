import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import {
  baseOf,
  commitAll,
  commitFile,
  type Fixture,
  git,
  implemented,
  worktreeOf,
} from "../fixtures/launcher.ts";

export function twoCommits() {
  const f = implemented();
  const worktree = worktreeOf(f);
  commitAll(f, "first");
  commitFile(worktree, "SECOND.md", "second commit\n");
  assert.equal(git(worktree, "rev-list", "--count", `${baseOf(f)}..HEAD`), "2");
  return { f, worktree, tree: git(worktree, "rev-parse", "HEAD^{tree}") };
}

export function rejectCommit(
  f: Fixture,
  command = "echo rejected by the hook >&2; exit 1",
) {
  const hook = git(
    worktreeOf(f),
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "hooks/pre-commit",
  );
  writeFileSync(hook, `#!/bin/sh\n${command}\n`, { mode: 0o755 });
}

export function notDone(f: Fixture) {
  const worktree = worktreeOf(f);
  const base = baseOf(f);
  return {
    ok: false,
    reason: "not-done",
    detail: `HEAD of the worktree ${worktree} is ${base}, the commit to stack the change on, so the change is not committed.`,
    round: 1,
    session_id: "s-1",
    tree: git(worktree, "rev-parse", base + "^{tree}"),
    next: {
      action: "resume",
      condition: "same-worktree",
      args: ["resume", worktree],
    },
  };
}
