/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("publish preserves another staged version of a reviewed path", (t) => {
  const f = setupPush(t);
  const path = join(f.cwd, "[id].ts");
  writeFileSync(path, "another staged edit");
  f.git("--literal-pathspecs", "add", "--", "[id].ts");
  const staged = f.git("rev-parse", ":[id].ts");
  writeFileSync(path, "after");
  writeFileSync(join(f.source, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  assert.equal(f.git("rev-parse", ":[id].ts"), staged);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
});

test("publish preserves another staged version written during staging", (t) => {
  const f = setupPush(t);
  const blob = f.git("hash-object", "-w", join(f.dir, "body"));
  writeFileSync(join(f.source, ".git/hooks/post-index-change"), `#!/bin/sh
case "$GIT_INDEX_FILE" in */.git/worktrees/*/sweep-*/index) exit 0 ;; esac
test "$(git show ':[id].ts')" = after || exit 0
test ! -e "$BARE.staged" || exit 0
git update-index --cacheinfo '100644,${blob},[id].ts' && git rev-parse ':[id].ts' > "$BARE.staged"
`, { mode: 0o755 });
  const result = f.publish();
  assert.equal(readFileSync(join(f.dir, "origin.git.staged"), "utf8").trim(), blob);
  assert.equal(f.git("rev-parse", ":[id].ts"), blob);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.equal(result.status, 1, result.stdout);
});

for (const change of ["mode", "deletion"]) {
  test("publish preserves a conflicting staged " + change + " of a reviewed file", (t) => {
    const f = setupPush(t);
    if (change === "mode") f.git("--literal-pathspecs", "add", "--chmod=+x", "--", "[id].ts");
    else f.git("--literal-pathspecs", "rm", "--cached", "--", "[id].ts");
    const before = f.git("ls-files", "--stage");
    const result = f.publish();
    assert.equal(result.status, 1, result.stdout);
    assert.equal(f.git("ls-files", "--stage"), before);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal(f.remote("branch", "--list", f.branch), "");
  });
}
