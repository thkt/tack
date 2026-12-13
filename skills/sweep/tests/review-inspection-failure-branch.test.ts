/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("tree reports the actual checkout when a redirected inspection also leaves an unlisted file", (t) => {
  const f = setupPush(t);
  f.git("branch", "existing-work", f.base);
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index)
    git symbolic-ref HEAD refs/heads/existing-work
    echo unexpected > unlisted ;;
esac
`, { mode: 0o755 });
  const result = f.tree("[id].ts");
  assert.equal(f.git("branch", "--show-current"), "existing-work");
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "tree");
  assert.match(reply.detail, /unlisted/);
  assert.equal(reply.branch, "existing-work");
  assert.equal(reply.tree, undefined);
});

test("failed preflight preserves the inspection error and reports a redirected non-BASE HEAD", (t) => {
  const f = setupPush(t);
  const head = f.git("commit-tree", "HEAD^{tree}", "-p", f.base, "-m", "local");
  f.git("branch", "existing-work", head);
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index)
    git symbolic-ref HEAD refs/heads/existing-work
    echo unexpected > unlisted ;;
esac
`, { mode: 0o755 });
  const result = f.publish();
  const reply = JSON.parse(result.stdout);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(reply.stage, "preflight");
  assert.match(reply.detail, /unlisted/);
  assert.equal(reply.commit, head);
  assert.equal(reply.branch, "existing-work");
  assert.equal(f.remote("branch", "--list", f.branch), "");
});
