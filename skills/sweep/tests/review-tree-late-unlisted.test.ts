/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("tree refuses an unlisted file created while populating the temporary index", (t) => {
  const f = setupPush(t);
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index)
    if ! git diff --cached --quiet HEAD --; then
      printf 'unreviewed' > unlisted
    fi ;;
esac
`, { mode: 0o755 });
  const result = f.tree("[id].ts");
  assert.ok(existsSync(join(f.cwd, "unlisted")));
  assert.equal(result.status, 1, result.stdout);
  assert.equal(JSON.parse(result.stdout).ok, false);
});

test("tree rechecks the real index for an unlisted staged addition left by a hook", (t) => {
  const f = setupPush(t);
  const blob = f.git("rev-parse", "HEAD:[id].ts");
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index)
    if ! git diff --cached --quiet HEAD --; then
      unset GIT_INDEX_FILE
      git update-index --add --cacheinfo 100644,${blob},unlisted
    fi ;;
esac
`, { mode: 0o755 });
  const result = f.tree("[id].ts");
  assert.equal(f.git("rev-parse", ":unlisted"), blob);
  assert.equal(existsSync(join(f.cwd, "unlisted")), false);
  assert.equal(result.status, 1, result.stdout);
  assert.match(JSON.parse(result.stdout).detail, /unlisted/);
});
