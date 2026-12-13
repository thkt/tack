/// <reference types="node" />
import assert from "node:assert/strict";
import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("a mode change after inspection cannot be published with core.fileMode disabled", (t) => {
  const f = setupPush(t);
  f.git("config", "core.fileMode", "false");
  const path = join(f.cwd, "[id].ts");
  chmodSync(path, 0o755);
  assert.ok(statSync(path).mode & 0o100);
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  assert.equal(f.git("rev-parse", "HEAD"), f.base, result.stdout);
  assert.equal(f.remote("branch", "--list", f.branch), "", result.stdout);
  assert.equal(JSON.parse(result.stdout).stage, "preflight");
});
