/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("preflight reports a commit already left on the dedicated branch", (t) => {
  const f = setupPush(t);
  f.git("commit", "--allow-empty", "--only", "-m", "local change");
  const head = f.git("rev-parse", "HEAD");
  assert.notEqual(head, f.base);
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "preflight");
  assert.equal(reply.worktree, f.cwd);
  assert.equal(reply.branch, f.branch);
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.equal(reply.commit, head, result.stdout);
});
