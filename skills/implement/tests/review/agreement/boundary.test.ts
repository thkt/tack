import { replayProblem } from "../fixtures/replay.ts";
import { cleanReview, pendingReview } from "../dependency/fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("invalid agreement boundaries cannot erase pending questions", () => {
  const first = pendingReview();
  const clean = cleanReview("d");
  const stored = { issue_digest: "d", reviews: [first, clean] };
  const b = { after: 1, issue_digest: "B", rereads: 0 };
  const a = { ...b, issue_digest: "d" };
  for (const agreement_changes of [
    [a],
    [b],
    [b, b, a],
    [b, a, { ...b, after: 3 }, { ...a, after: 3 }],
    [b, a, { ...b, after: 2 }],
    [
      { ...b, rereads: 1 },
      { ...a, rereads: 1 },
    ],
  ]) {
    assert.equal(
      replayProblem({ ...stored, agreement_changes })?.reason,
      "review-inconsistent",
    );
  }
  assert.equal(replayProblem({ ...stored, agreement_changes: [b, a] }), null);
});
