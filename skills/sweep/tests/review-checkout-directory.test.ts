/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupPush } from "./push-fixture.ts";

test("a reviewed file replaced by a directory before publish cannot stage unreviewed descendants", (t) => {
  const f = setupPush(t);
  const path = join(f.cwd, "[id].ts");
  rmSync(path);
  mkdirSync(path);
  writeFileSync(join(path, "private"), "private");
  writeFileSync(join(f.source, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  assert.equal(JSON.parse(result.stdout).stage, "preflight");
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.ok(!f.git("ls-files").split("\n").includes("[id].ts/private"));
  assert.equal(f.git("diff", "--cached", "--name-only"), "");
});
