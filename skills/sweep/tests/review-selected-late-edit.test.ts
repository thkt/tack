/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

for (const operation of ["tree", "publish"]) {
  test(operation + " rejects a selected file changed after temporary staging", (t) => {
    const f = setupPush(t);
    writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index)
    if test "$(git show ':[id].ts')" = after; then
      printf 'unreviewed replacement' > '[id].ts'
    fi ;;
esac
`, { mode: 0o755 });
    const before = f.git("ls-files", "--stage");
    const result = operation === "tree" ? f.tree("[id].ts") : f.publish();
    assert.equal(readFileSync(join(f.cwd, "[id].ts"), "utf8"), "unreviewed replacement");
    assert.equal(f.git("ls-files", "--stage"), before);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(JSON.parse(result.stdout).stage, operation === "tree" ? "tree" : "preflight", result.stdout);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal(f.remote("branch", "--list", f.branch), "");
  });
}
