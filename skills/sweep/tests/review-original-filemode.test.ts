/// <reference types="node" />
import assert from "node:assert/strict";
import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("step 1 detects an original mode-only change with core.fileMode disabled", (t) => {
  const { source, git, inspect } = setupLinked(t, { chosen: "before" });
  const original = (...args: string[]) => git("-C", source, ...args);
  original("config", "core.fileMode", "false");
  const path = join(source, "chosen");
  chmodSync(path, 0o755);
  assert.ok(statSync(path).mode & 0o100);
  assert.equal(original("ls-files", "-v", "chosen"), "H chosen");
  assert.equal(original("--no-optional-locks", "status", "--porcelain", "-uall"), "");
  assert.equal(inspect(source).find((row) => row.path === "chosen")?.index, " M");
  assert.equal(original("config", "core.fileMode"), "false");
});
