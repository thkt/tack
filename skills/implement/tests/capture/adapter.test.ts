import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { test } from "node:test";

const ADAPTER = resolve(import.meta.dirname, "../../scripts/capture/runner.ts");
for (const [label, args] of [
  ["missing arguments", []],
  ["relative script", ["script.ts", "/out"]],
  ["relative output", ["/script.ts", "out"]],
] as const)
  test("capture rejects " + label, () => {
    const run = spawnSync(process.execPath, [ADAPTER, ...args], {
      encoding: "utf8",
    });
    assert.equal(run.status, 1);
    assert.match(
      run.stderr,
      /Usage: bun capture\/runner\.ts ABSOLUTE_SCRIPT ABSOLUTE_OUTPUT/,
    );
  });
