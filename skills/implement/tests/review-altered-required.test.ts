import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../scripts/review-history.ts";
import { requiredReview } from "./_evidence.ts";

test("an active finding must retain the proof that established it", () => {
  const original = requiredReview();
  assert.equal(recordProblem(".", { reviews: [original] }), null);
  for (const change of [
    { proof: { kind: "none", path: "", content: "", rule: "" } },
    { action: "other" },
    { base: { verdict: "passes", output: "" } },
    { quote: "other" },
    { reopened: [{ side: "launch" }] },
  ]) {
    const changed = {
      ...original,
      required: [{ ...original.required[0], ...change }],
    };
    assert.equal(
      recordProblem(".", { reviews: [changed] })?.reason,
      "review-inconsistent",
    );
  }
});
