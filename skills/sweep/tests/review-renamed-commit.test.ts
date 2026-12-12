/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("a post-commit branch rename reports the commit left in the worktree", (t) => {
  const f = setupPush(t);
  writeFileSync(join(f.source, ".git/hooks/post-commit"), "#!/bin/sh\necho rename-diagnostic >&2\ngit branch -m renamed-after-commit\n", { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "commit");
  assert.equal(f.git("branch", "--show-current"), "renamed-after-commit");
  assert.equal(f.git("rev-parse", "HEAD^"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.equal(f.remote("branch", "--list", "renamed-after-commit"), "");
  assert.equal(reply.commit, f.git("rev-parse", "HEAD"), result.stdout);
  assert.equal(reply.branch, "renamed-after-commit");
  assert.ok(reply.detail.includes("refs/heads/" + f.branch));
  assert.match(reply.detail, /rename-diagnostic/);
});
