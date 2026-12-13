/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("preflight reports an advanced detached commit left in the dedicated worktree", (t) => {
  const f = setupPush(t);
  f.git("switch", "--detach");
  f.git("commit", "--allow-empty", "--only", "-m", "detached local change");
  const head = f.git("rev-parse", "HEAD");
  assert.notEqual(head, f.base);
  const result = f.publish();
  assert.equal(f.git("rev-parse", "HEAD"), head);
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "preflight");
  assert.equal(reply.worktree, f.cwd);
  assert.equal(f.git("branch", "--show-current"), "");
  assert.equal(reply.branch, undefined);
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.equal(reply.commit, head, result.stdout);
  assert.match(reply.detail, /Expected a sweep branch/);
});
