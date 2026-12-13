/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("a renamed checkout retains the expected branch in the failure detail", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  writeFileSync(join(f.source, ".git/hooks/post-checkout"), "#!/bin/sh\ngit branch -m renamed-after-checkout\n", { mode: 0o755 });
  const result = f.run("start", "refactor/sweep-tests");
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "worktree");
  const actual = f.git("-C", reply.worktree, "branch", "--show-current");
  assert.equal(actual, "renamed-after-checkout");
  assert.equal(f.git("-C", reply.worktree, "rev-parse", "HEAD"), f.base);
  assert.equal(f.git("branch", "--list", "refactor/sweep-tests"), "");
  assert.equal(reply.branch, actual, result.stdout);
  assert.match(reply.detail, /Unexpected worktree checkout/);
  assert.ok(reply.detail.includes("refactor/sweep-tests"));
});

test("a hook that fails after renaming the checkout retains its diagnostic and branch", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  writeFileSync(join(f.source, ".git/hooks/post-checkout"), "#!/bin/sh\ngit branch -m renamed-after-checkout\necho checkout-stop >&2\nexit 1\n", { mode: 0o755 });
  const result = f.run("start", "refactor/sweep-tests");
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "worktree");
  assert.match(reply.detail, /checkout-stop/);
  assert.equal(f.git("-C", reply.worktree, "branch", "--show-current"), "renamed-after-checkout");
  assert.equal(reply.branch, "renamed-after-checkout");
});
