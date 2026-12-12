/// <reference types="node" />
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("unreadable untracked directory stops tree and publish", (t) => {
  const f = setupPush(t);
  const dir = join(f.cwd, "unlisted");
  mkdirSync(dir);
  writeFileSync(join(dir, "private"), "unreviewed");
  chmodSync(dir, 0);
  try {
    try {
      readdirSync(dir);
    } catch (error) {
      assert.equal((error as NodeJS.ErrnoException).code, "EACCES");
    }
    const check = f.tree("[id].ts");
    const result = f.publish();
    assert.equal(check.status, 1, check.stdout);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(JSON.parse(result.stdout).stage, "preflight", result.stdout);
    for (const response of [check, result]) assert.match(JSON.parse(response.stdout).detail, /unlisted/);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal(f.remote("branch", "--list", f.branch), "");
  } finally {
    chmodSync(dir, 0o755);
  }
});

test("a warning only from the temporary index stops tree and publish", (t) => {
  const f = setupPush(t);
  writeFileSync(join(f.dir, "git"), `#!/bin/sh
real=$(PATH="\${PATH#*:}" command -v git)
case " $* " in
  *" status "*) if [ -n "$GIT_INDEX_FILE" ]; then echo "warning: cannot open directory unlisted" >&2; fi ;;
esac
exec "$real" "$@"
`, { mode: 0o755 });
  for (const result of [f.tree("[id].ts"), f.publish()]) {
    assert.equal(result.status, 1, result.stdout);
    assert.match(JSON.parse(result.stdout).detail, /cannot open directory unlisted/);
  }
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
});
