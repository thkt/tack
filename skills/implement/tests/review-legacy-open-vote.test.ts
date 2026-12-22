import test from "node:test";
import assert from "node:assert/strict";
import { recordProblem } from "../scripts/review-history.ts";
import { finding, failed } from "./_evidence.ts";
test("legacy reviewer open votes survive an unrunnable recheck", () => {
  const key = "1-self-1";
  const first = {
    round: 1,
    tree: "a",
    issue_digest: "d",
    required: [
      {
        ...finding,
        key,
        side: "self" as const,
        basis: "quoted",
        current: failed,
        base: failed,
        reopened: [],
      },
    ],
    verdict: "rejected",
  };
  const vote = (state: string) => ({
    previous: [{ key, state, reason: "checked" }],
    findings: [],
    treatments: [],
  });
  const second = {
    round: 2,
    tree: "b",
    issue_digest: "d",
    required: [],
    verdict: "accepted",
    rechecks: [
      {
        key,
        current: { verdict: "unrunnable", reason: "timeout", output: "" },
        state: "unrunnable",
        reason: "timeout",
      },
    ],
    self: vote("fixed"),
    independent: vote("fixed"),
  };
  assert.equal(recordProblem(".", { reviews: [first, second] }), null);
  assert.equal(
    recordProblem(".", { reviews: [first, { ...second, self: vote("open") }] })
      ?.reason,
    "review-inconsistent",
  );
});
