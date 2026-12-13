/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("start detects a checkout redirected during temporary index inspection", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  f.git("branch", "existing-work", f.base);
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index) git symbolic-ref HEAD refs/heads/existing-work ;;
esac
`, { mode: 0o755 });
  const result = f.run("start", "refactor/sweep-state");
  const reply = JSON.parse(result.stdout);
  const actual = f.git("-C", reply.worktree, "branch", "--show-current");
  assert.equal(f.git("-C", reply.worktree, "rev-parse", "HEAD"), f.base);
  assert.equal(actual, "existing-work");
  assert.equal(result.status, 1, result.stdout);
  assert.equal(reply.stage, "worktree");
  assert.equal(reply.branch, actual, result.stdout);
  assert.equal(reply.target, undefined);
});

test("start reports a new HEAD left on the requested branch during index inspection", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const branch = "refactor/sweep-state";
  const advanced = f.git("commit-tree", "HEAD^{tree}", "-p", f.base, "-m", "advanced");
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index) git update-ref HEAD ${advanced} ;;
esac
`, { mode: 0o755 });
  const result = f.run("start", branch);
  const reply = JSON.parse(result.stdout);
  assert.equal(f.git("-C", reply.worktree, "rev-parse", "HEAD"), advanced);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(reply.stage, "worktree");
  assert.equal(reply.branch, branch);
  assert.equal(reply.commit, advanced);
  assert.equal(reply.target, undefined);
});

test("start does not report a branch as checked out after an index hook detaches HEAD", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index) git update-ref --no-deref HEAD ${f.base} ;;
esac
`, { mode: 0o755 });
  const result = f.run("start", "refactor/sweep-state");
  const reply = JSON.parse(result.stdout);
  assert.equal(f.git("-C", reply.worktree, "branch", "--show-current"), "");
  assert.equal(result.status, 1, result.stdout);
  assert.equal(reply.stage, "worktree");
  assert.equal(reply.branch, undefined);
  assert.equal(reply.target, undefined);
});
