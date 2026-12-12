/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("start reports the branch left by a post-checkout rename", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  writeFileSync(join(f.source, ".git/hooks/post-checkout"), "#!/bin/sh\ngit branch -m renamed-after-checkout\n", { mode: 0o755 });
  const result = f.run("start", "refactor/sweep-state");
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "worktree");
  assert.equal(f.git("-C", reply.worktree, "branch", "--show-current"), "renamed-after-checkout");
  assert.equal(f.git("-C", reply.worktree, "rev-parse", "HEAD"), f.base);
  assert.equal(reply.branch, "renamed-after-checkout", result.stdout);
  assert.match(reply.detail, /Unexpected worktree checkout/);
});
