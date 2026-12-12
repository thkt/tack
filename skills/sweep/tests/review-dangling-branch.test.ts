/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("start preserves a dangling symbolic branch and selects the next name", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const branch = "refactor/sweep-state";
  const ref = "refs/heads/" + branch;
  const target = "refs/heads/never-born";
  f.git("symbolic-ref", ref, target);
  assert.equal(f.git("symbolic-ref", ref), target);
  const result = f.run("start", branch);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).branch, branch + "-2");
  assert.equal(f.git("symbolic-ref", ref), target);
  assert.equal(f.git("branch", "--list", "never-born"), "");
});

test("a ref lookup error stops start before worktree creation", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const before = f.git("worktree", "list", "--porcelain");
  writeFileSync(join(f.dir, "git"), `#!/bin/sh
case " $* " in
  *" show-ref --exists "*) echo "lookup failed" >&2; exit 1 ;;
esac
real=$(PATH="\${PATH#*:}" command -v git)
exec "$real" "$@"
`, { mode: 0o755 });
  const result = f.run("start", "refactor/sweep-state");
  assert.equal(result.status, 1, result.stdout);
  assert.match(JSON.parse(result.stdout).detail, /lookup failed/);
  assert.equal(f.git("worktree", "list", "--porcelain"), before);
  assert.equal(f.git("branch", "--list", "refactor/sweep-state"), "");
});
