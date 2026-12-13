/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("start reports a commit left by post-checkout", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  writeFileSync(join(f.source, ".git/hooks/post-checkout"), "#!/bin/sh\ngit commit --allow-empty -m checkout-created\n", { mode: 0o755 });
  const result = f.run("start", "refactor/sweep-state");
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "worktree");
  assert.equal(f.git("-C", reply.worktree, "branch", "--show-current"), "refactor/sweep-state");
  const actual = f.git("-C", reply.worktree, "rev-parse", "HEAD");
  assert.notEqual(actual, f.base);
  assert.equal(f.git("-C", reply.worktree, "rev-parse", "HEAD^"), f.base);
  assert.equal(reply.commit, actual, result.stdout);
  assert.equal(reply.branch, "refactor/sweep-state", result.stdout);
  assert.match(reply.detail, /Unexpected worktree checkout/);
});
