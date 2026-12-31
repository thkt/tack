import { replayProblem } from "../fixtures/replay.ts";
import {
  cleanReview,
  dependencyHistory,
  pendingReview,
} from "../dependency/fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { missing, required } from "../fixtures/evidence.ts";

import { panelContext, sealPanel } from "../../../scripts/review/decisions.ts";
import { tracked } from "../../../scripts/review/findings.ts";
import {
  currentReviewOf,
  unresolvedOf,
} from "../../../scripts/review/history.ts";

const clean = cleanReview("new");

test("a clean review after re-agreement can supersede an old pending question", () => {
  const first = pendingReview();
  assert.equal(replayProblem({ reviews: [first] }), null);
  assert.equal(
    replayProblem({ reviews: [first, cleanReview("d")] })?.reason,
    "review-inconsistent",
  );
  const restored = {
    reviews: [first, cleanReview("d")],
    agreement_changes: [
      { after: 1, rereads: 0, issue_digest: "new" },
      { after: 1, rereads: 0, issue_digest: "d" },
    ],
  };
  assert.equal(replayProblem(restored), null);
  assert.deepEqual(unresolvedOf(restored, currentReviewOf(restored)), {
    unresolved: [],
    review_gaps: [],
  });
  assert.deepEqual(tracked(first, "new"), []);
  assert.equal(replayProblem({ reviews: [first, clean] }), null);
});

test("re-agreement cannot erase a required finding with an empty review", () => {
  const { add, fresh, history } = dependencyHistory();
  add([fresh("1-self-1")], [required]);
  const agreement_changes = [{ after: 1, rereads: 0, issue_digest: "new" }];
  assert.equal(replayProblem({ reviews: history, agreement_changes }), null);
  assert.equal(
    replayProblem({ reviews: [...history, clean], agreement_changes })?.reason,
    "review-inconsistent",
  );
});

test("a clean round after re-agreement needs a complete independent review and validates any saved self review", () => {
  const first = pendingReview();
  const check = (second: object) =>
    replayProblem({
      reviews: [
        first,
        { ...second, empty_seal: panelContext(".", {}, { ...second }) },
      ],
    });
  assert.equal(check(clean), null);
  for (const side of ["self", "independent"] as const) {
    const { [side]: review, ...damaged } = clean;
    if (side === "independent")
      assert.equal(check(damaged)?.reason, "review-inconsistent");
    else assert.equal(check(damaged), null);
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

test("a panel review cannot include a treatment without a finding", () => {
  const { panel_seal: _, ...record } = pendingReview();
  const check = (independent: unknown) => {
    const changed = { ...record, independent };
    return replayProblem({
      reviews: [{ ...changed, panel_seal: sealPanel(".", {}, changed) }],
    });
  };
  assert.equal(check(record.independent), null);
  assert.equal(
    check({ ...missing.independent, treatments: missing.self.treatments })
      ?.reason,
    "review-inconsistent",
  );
});
