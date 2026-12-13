/// <reference types="node" />
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("start skips an unborn branch already checked out in another worktree", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const branch = "refactor/sweep-state";
  const pending = join(f.dir, "pending");
  f.git("worktree", "add", "--orphan", "-b", branch, pending);
  assert.equal(f.git("-C", pending, "symbolic-ref", "HEAD"), "refs/heads/" + branch);
  const result = f.run("start", branch);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).branch, branch + "-2");
  assert.equal(f.git("for-each-ref", "--format=%(objectname)", "refs/heads/" + branch), "");
  assert.equal(f.git("-C", pending, "symbolic-ref", "HEAD"), "refs/heads/" + branch);
});
