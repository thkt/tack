/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("reports the actual checkout when the original branch is recreated at the new commit", (t) => {
  const f = setupPush(t);
  writeFileSync(join(f.source, ".git/hooks/post-commit"), `#!/bin/sh\necho rename-diagnostic >&2\ngit branch -m renamed-after-commit && git branch ${f.branch} HEAD\n`, { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "commit");
  assert.equal(f.git("branch", "--show-current"), "renamed-after-commit");
  assert.equal(f.git("rev-parse", f.branch), f.git("rev-parse", "HEAD"));
  assert.equal(f.git("rev-parse", "HEAD^"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.equal(f.remote("branch", "--list", "renamed-after-commit"), "");
  assert.equal(reply.commit, f.git("rev-parse", "HEAD"), result.stdout);
  assert.equal(reply.branch, "renamed-after-commit", result.stdout);
  assert.match(reply.detail, /Commit branch changed/);
  assert.match(reply.detail, /rename-diagnostic/);
});
