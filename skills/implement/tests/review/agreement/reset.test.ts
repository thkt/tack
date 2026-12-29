import { cleanReview, dependencyHistory } from "../dependency/fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { missing } from "../fixtures/evidence.ts";

import { decisionProblem, tracked } from "../../../scripts/review/decisions.ts";
import {
  currentReviewOf,
  unresolvedOf,
  recordProblem,
} from "../../../scripts/review/history.ts";

function pendingReview() {
  const { fresh, add, history } = dependencyHistory();
  add([fresh("1-self-1")], [{}]);
  const first = history[0];
  assert.ok(Array.isArray(first.pending) && first.pending.length === 1);
  return first;
}

const clean = cleanReview("new");

test("a clean review after re-agreement can supersede an old pending question", () => {
  const first = pendingReview();
  assert.equal(decisionProblem(".", { reviews: [first] }), null);
  assert.equal(
    decisionProblem(".", { reviews: [first, cleanReview("d")] })?.reason,
    "review-inconsistent",
  );
  const restored = {
    reviews: [first, cleanReview("d")],
    agreement_changes: [
      { after: 1, rereads: 0, issue_digest: "new" },
      { after: 1, rereads: 0, issue_digest: "d" },
    ],
  };
  assert.equal(decisionProblem(".", restored), null);
  assert.deepEqual(unresolvedOf(restored, currentReviewOf(restored)), {
    unresolved: [],
    review_gaps: [],
  });
  assert.deepEqual(tracked(first, "new"), []);
  assert.equal(decisionProblem(".", { reviews: [first, clean] }), null);
});

test("a clean round after re-agreement still needs both complete reviews", () => {
  const first = pendingReview();
  const check = (second: object) =>
    recordProblem(".", { reviews: [first, second] });
  assert.equal(check(clean), null);
  for (const side of ["self", "independent"] as const) {
    const { [side]: review, ...damaged } = clean;
    assert.equal(check(damaged)?.reason, "review-inconsistent", side);
    assert.equal(
      check({
        ...clean,
        [side]: { ...review, treatments: missing.self.treatments },
      })?.reason,
      "review-inconsistent",
      side,
    );
  }
});
