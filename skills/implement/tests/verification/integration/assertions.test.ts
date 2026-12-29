import assert from "node:assert/strict";
import test from "node:test";
import { assertionImports } from "../../../scripts/verification/imports.ts";
import { compareCases } from "../../../scripts/verification/audit.ts";
test("trace both node assertion entry points, leaving unrelated imports alone", () => {
  const text =
    'import a from "node:assert/strict"; const b = require("assert"); import {expect} from "bun:test";';
  const imports = assertionImports("check.test.ts", text);
  assert.ok(Array.isArray(imports));
  assert.deepEqual(
    imports.map((e) => e.name),
    ["assert", "node:assert/strict"],
  );
});
test("node assertions cannot disappear behind an unchanged expect count", () => {
  const file = (nodeAssertions: number) => ({
    path: "check.test.ts",
    output: "",
    code: 0,
    cases: [
      {
        name: "boundary",
        skipped: false,
        failed: false,
        assertions: "1",
        nodeAssertions,
      },
    ],
  });
  const originals = { independent: [file(2)] };
  assert.equal(
    compareCases([file(0)], originals),
    'independent lost nodeAssertions: ["check.test.ts","","boundary"]',
  );
  assert.deepEqual(compareCases([file(2)], originals), []);
  assert.deepEqual(compareCases([file(1)], originals), [
    {
      source: "independent",
      path: "check.test.ts",
      suite: undefined,
      name: "boundary",
      kind: "assert",
      before: 2,
      after: 1,
    },
  ]);
});
