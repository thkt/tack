import assert from "node:assert/strict";
import test from "node:test";
import { decisionProblem } from "../../../scripts/review/decisions.ts";
import { missing } from "../fixtures/evidence.ts";

test("a new review cannot omit a finding assessment from either side", () => {
  for (const record of [
    missing,
    { ...missing, independent: missing.self, self: missing.independent },
  ]) {
    assert.equal(
      decisionProblem(".", { reviews: [record] })?.reason,
      "review-inconsistent",
    );
  }
});
