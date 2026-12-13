/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("publish stops before commit on an unlisted change from real index staging", (t) => {
  const f = setupPush(t);
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */worktrees/*/sweep-*/index) exit 0 ;;
esac
if test "$(git show ':[id].ts')" = after; then
  echo unexpected > unlisted
fi
`, { mode: 0o755 });
  const result = f.publish();
  assert.ok(existsSync(join(f.cwd, "unlisted")));
  assert.equal(f.git("rev-parse", "HEAD"), f.base, result.stdout);
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stdout).detail, /unlisted/);
});
