import test from "node:test";
import assert from "node:assert/strict";
import { decisionProblem, reviewHistory } from "../scripts/decisions.ts";
test("first new agreement boundary can follow a legacy reread without a review", () => {
  const side = { findings: [], treatments: [], previous: [] };
  const reviews = [
    {
      round: 1,
      issue_digest: "A",
      at: "2026-01-01T00:00:00.000Z",
      verdict: "accepted",
      tree: "t",
      required: [],
      self: side,
      independent: side,
    },
  ];
  const old = {
    reviews,
    issue_digest: "B",
    rereads: [{ round: 1, issue_digest: "B", at: "2026-01-02T00:00:00.000Z" }],
  };
  assert.equal(decisionProblem(".", old), null);
  const updated = {
    ...old,
    issue_digest: "A",
    agreement_changes: [{ after: 1, issue_digest: "A", rereads: 1 }],
  };
  assert.equal(
    (reviewHistory(updated).at(-1) as Record<string, unknown>).issue_digest,
    null,
  );
  assert.equal(decisionProblem(".", updated), null);

  for (const at of ["2025-12-31T00:00:00.000Z", "invalid"]) {
    const rereads = [{ ...old.rereads[0], at }];
    assert.equal(
      decisionProblem(".", { ...updated, rereads })?.reason,
      "review-inconsistent",
    );
  }
  assert.equal(
    decisionProblem(".", {
      ...updated,
      agreement_changes: [{ after: 1, issue_digest: "A", rereads: 0 }],
    })?.reason,
    "review-inconsistent",
  );
});
