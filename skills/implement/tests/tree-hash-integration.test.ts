/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { integrateCopy } from "../scripts/integration.ts";
import { integrationScenario } from "./_tree-hash-integration.ts";

test("integration executes both originals and applies independent tests with mixed working content", async () => {
  const result = await integrationScenario(integrateCopy, 4, 1);
  assert.equal(result.problem, null);
  assert.equal(result.joined, true);
});

test("an external edit during mapping prevents integration from publishing stale success", async () => {
  const result = await integrationScenario(integrateCopy, 4, 1, (root) => {
    const edit = spawnSync(process.execPath, [
      "-e",
      "require('node:fs').writeFileSync(process.argv[1], 'edited by another process')",
      join(root, "data-0"),
    ]);
    assert.equal(edit.status, 0);
  });
  assert.equal(result.problem?.reason, "verification-technical");
  assert.match(result.problem?.detail ?? "", /"outcome":"stale"/);
  assert.equal(result.joined, false);
});
