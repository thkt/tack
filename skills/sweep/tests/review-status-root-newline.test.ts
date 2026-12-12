/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { setupLinked } from "./push-fixture.ts";

test("inspection preserves a checkout root ending in a newline", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const root = join(f.dir, "checkout\n");
  f.git("clone", join(f.dir, "origin.git"), root);
  const script = fileURLToPath(new URL("../scripts/git-sweep-status", import.meta.url));
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
  assert.equal(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: root, env, encoding: "utf8" }), root + "\n");
  assert.equal(execFileSync(script, [], { cwd: root, env, encoding: "utf8" }), "");
});
