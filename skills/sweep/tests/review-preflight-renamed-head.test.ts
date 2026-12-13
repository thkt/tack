/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("preflight reports a non-BASE commit after the dedicated branch is renamed", (t) => {
  const f = setupPush(t);
  f.git("commit", "--allow-empty", "--only", "-m", "local change");
  const head = f.git("rev-parse", "HEAD");
  assert.notEqual(head, f.base);
  f.git("branch", "-m", "renamed-before-publish");
  const result = f.publish();
  assert.equal(f.git("rev-parse", "HEAD"), head);
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "preflight");
  assert.equal(reply.worktree, f.cwd);
  assert.equal(reply.branch, "renamed-before-publish");
  assert.equal(f.remote("branch", "--list", "renamed-before-publish"), "");
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.equal(reply.commit, head, result.stdout);
  assert.match(reply.detail, /Expected a sweep branch/);
});
