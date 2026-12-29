import test from "node:test";
import assert from "node:assert/strict";
import { effective } from "../../../scripts/review/decisions.ts";
test("a confirmed duplicate cannot bypass a pending dependency", () => {
  const result = effective({
    required: [{ key: "a" }, { key: "b" }],
    pending: [{ key: "order" }],
    evidence: [
      { key: "a", identity: "a", depends_on: ["order"] },
      { key: "b", identity: "a", depends_on: [] },
    ],
  });
  assert.deepEqual(result.repairable, []);
});
test("dependencies through a duplicate block only related repairs", () => {
  const result = effective({
    required: [{ key: "a" }, { key: "b" }, { key: "c" }, { key: "lock" }],
    pending: [{ key: "order" }],
    evidence: [
      { key: "b", identity: "a", depends_on: ["order"] },
      { key: "a", identity: "a" },
      { key: "c", depends_on: ["a"] },
    ],
  });
  assert.deepEqual(result.repairable, [{ key: "lock" }]);
});
