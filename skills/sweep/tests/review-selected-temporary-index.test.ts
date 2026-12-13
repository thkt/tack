/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("tree never returns a selected blob substituted by an index hook", (t) => {
  const f = setupPush(t);
  const blob = f.git("hash-object", "-w", join(f.dir, "body"));
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in
  */.git/worktrees/*/sweep-*/index)
    if test "$(git show ':[id].ts')" = after; then
      git update-index --add --cacheinfo '100644,${blob},[id].ts'
    fi ;;
esac
`, { mode: 0o755 });
  const result = f.tree("[id].ts");
  assert.equal(readFileSync(join(f.cwd, "[id].ts"), "utf8"), "after");
  assert.equal(result.status, 1, result.stdout);
  assert.equal(JSON.parse(result.stdout).tree, undefined);
});
