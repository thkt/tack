import test from "node:test";
import assert from "node:assert/strict";
import { disagrees } from "../../../scripts/review/evidence.ts";
import { finding, missing } from "../fixtures/evidence.ts";
import { answer } from "../fixtures/panel.ts";
test("different proposed proof corrections need reconciliation", () => {
  const report = {
    key: "1-self-1",
    token: "x",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
  };
  const a = answer(report, { valid: false, correction: finding.proof });
  const b = answer(report, {
    valid: false,
    correction: { ...finding.proof, content: "expect(other()).toBe(2)" },
  });
  assert.equal(disagrees({ self: [a], independent: [b] }, 0), true);
});
test("different targeted faults require exchange too", () => {
  const report = {
    key: "1-self-1",
    token: "x",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
  };
  const a = answer(report, {
    fault: { path: "queue.ts", before: "read(null)", after: "read(1)" },
  });
  const b = { ...a, fault: { ...a.fault, after: "read(2)" } };
  assert.equal(disagrees({ self: [a], independent: [b] }, 0), true);
  assert.equal(disagrees({ self: [b], independent: [b] }, 0), false);
});
