import {
  assertSucceeded,
  ISSUE_REPLY,
  fakeGh,
  fixture,
  refusing,
  outputOf,
  run,
  type Fixture,
  baseOf,
  commitAll,
  commitFile,
  git,
  implemented,
  worktreeOf,
} from "../fixtures/launcher.ts";

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";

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
    f.repo,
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

export const fresh = () => {
  const f = fixture();
  refusing(f, "claude");
  fakeGh(f, { ...ISSUE_REPLY, comments: [] });
  return f;
};

export const start = (f: Fixture, ...flags: string[]) =>
  outputOf(run(f, ["start", "42", "--repo", f.repo, ...flags]));
export const args = (result: Record<string, unknown>) =>
  (result.next as { args: string[] }).args;
export const resume = (
  f: Fixture,
  result: Record<string, unknown>,
  ...flags: string[]
) => assertSucceeded(run(f, [...args(result), ...flags]));
