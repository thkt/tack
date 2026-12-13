/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

for (const operation of ["tree", "publish"]) {
  test(operation + " rejects an unlisted file created while staging the temporary index", (t) => {
    const f = setupPush(t);
    writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index)
    if test "$(git show ':[id].ts')" = after; then
      echo unexpected > unlisted
    fi ;;
esac
`, { mode: 0o755 });
    const result = operation === "tree" ? f.tree("[id].ts") : f.publish();
    assert.ok(existsSync(join(f.cwd, "unlisted")));
    assert.equal(result.status, 1, result.stdout);
    assert.equal(JSON.parse(result.stdout).stage, operation === "tree" ? "tree" : "preflight", result.stdout);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal(f.remote("branch", "--list", f.branch), "");
  });
}
