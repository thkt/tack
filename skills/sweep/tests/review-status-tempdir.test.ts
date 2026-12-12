/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { setupLinked } from "./push-fixture.ts";

test("inspection does not report its own temporary index when TMPDIR is the clean worktree", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: f.cwd, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
  const script = fileURLToPath(new URL("../scripts/git-sweep-status", import.meta.url));
  const dir = f.git("rev-parse", "--absolute-git-dir");
  const before = readdirSync(dir).sort();
  assert.equal(f.git("--no-optional-locks", "status", "--porcelain", "-uall"), "");
  const changes = execFileSync(script, [], { cwd: f.cwd, env, encoding: "utf8" });
  assert.equal(changes, "");
  assert.equal(f.git("--no-optional-locks", "status", "--porcelain", "-uall"), "");
  assert.deepEqual(readdirSync(dir).sort(), before);
});
