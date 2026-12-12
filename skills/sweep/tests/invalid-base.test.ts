/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("a malformed BASE is a CLI usage error", () => {
  const result = spawnSync(process.execPath, ["skills/sweep/scripts/publish.ts", "tree", "0".repeat(64), "not-a-sha", "README.md"], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /usage/i);
});
