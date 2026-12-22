import test from "node:test";
import assert from "node:assert/strict";
import { recordProblem } from "../scripts/review-history.ts";
import { finding, failed } from "./_evidence.ts";
test("a failed test cannot be fixed in pre-assessment review history", () => {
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
    verdict: "rejected",
    required: [entry],
  };
  const second = {
    round: 2,
    issue_digest: "d",
    tree: "b",
    verdict: "accepted",
    required: [],
    rechecks: [{ key, state: "fixed", current: failed }],
  };
  assert.equal(
    recordProblem(".", {
      reviews: [
        first,
        {
          ...second,
          rechecks: [
            {
              key,
              state: "fixed",
              current: { verdict: "passes", output: "ok" },
            },
          ],
        },
      ],
    }),
    null,
  );
  assert.equal(
    recordProblem(".", { reviews: [first, second] })?.reason,
    "review-inconsistent",
  );
});
