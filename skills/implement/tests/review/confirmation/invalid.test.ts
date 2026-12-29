import test from "node:test";
import assert from "node:assert/strict";
import { effective, targetOf } from "../../../scripts/review/decisions.ts";
import { assess, finding, failed, missing } from "../fixtures/evidence.ts";
test("confirming the contract does not certify an invalid proof", () => {
  const key = "1-self-1";
  const a = assess({}, failed, failed, {
    valid: false,
    verification: "The assertion only calls a mock",
    missing: ["implementation measurement"],
    question: "Does this input belong to the contract?",
  });
  const pending = [
    targetOf(key, "self", finding, missing.self.treatments[0], a),
  ];
  const result = effective({
    pending,
    evidence: [{ key, ...a }],
    decisions: [
      { key, judgment: "require", reason: "The agreement includes this input" },
    ],
  });
  assert.deepEqual(result.repairable, []);
});
