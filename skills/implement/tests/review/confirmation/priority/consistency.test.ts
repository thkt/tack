import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../../../../scripts/review/history.ts";
import { assess, missing } from "../../fixtures/evidence.ts";

test("an accepted review cannot retain a pending question under an optional label", () => {
  const assessment = assess();
  for (const question of [assessment.question, null]) {
    const record = {
      ...missing,
      evidence: [
        { ...assessment, key: "1-self-1", priority: "optional", question },
      ],
    };
    assert.equal(
      recordProblem(".", { reviews: [record] })?.reason,
      "review-inconsistent",
    );
  }
});
