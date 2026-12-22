import test from "node:test";
import assert from "node:assert/strict";
import { recordProblem } from "../scripts/review-history.ts";
import { finding, failed } from "./_evidence.ts";
test("an omitted mandatory recheck cannot authorize a clean legacy round", () => {
  const key = "1-self-1";
  const entry = {
    ...finding,
    key,
    side: "self" as const,
    basis: "quoted",
    current: failed,
    base: failed,
    reopened: [],
  };
  const first = {
    round: 1,
    issue_digest: "d",
    tree: "a",
    verdict: "rejected" as const,
    required: [entry],
  };
  const second = {
    round: 2,
    issue_digest: "d",
    tree: "b",
    verdict: "accepted" as const,
    required: [],
    rechecks: [],
  };
  const valid = {
    ...second,
    rechecks: [
      {
        key,
        state: "fixed",
        current: { verdict: "passes" as const, output: "ok" },
      },
    ],
  };
  assert.equal(recordProblem(".", { reviews: [first, valid] }), null);
  assert.equal(
    recordProblem(".", { reviews: [first, second] })?.reason,
    "review-inconsistent",
  );
  assert.equal(
    recordProblem(".", {
      reviews: [first, { ...second, issue_digest: "new" }],
    }),
    null,
  );
  assert.equal(
    recordProblem(".", {
      reviews: [
        first,
        { ...valid, rechecks: [...valid.rechecks, ...valid.rechecks] },
      ],
    })?.reason,
    "review-inconsistent",
  );
  const uncited = {
    ...first,
    required: [{ ...entry, quote: "", basis: "proven" }],
  };
  assert.equal(
    recordProblem(".", {
      reviews: [uncited, { ...second, issue_digest: "new" }],
    })?.reason,
    "review-inconsistent",
  );
});
