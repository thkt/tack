import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../scripts/review-history.ts";
import { failed, requiredReview } from "./_evidence.ts";

test("an open recheck cannot disappear from an accepted round without a decision", () => {
  const first = requiredReview();
  const key = first.required[0].key;
  const empty = { findings: [], treatments: [], previous: [] };
  const next = {
    round: 2,
    issue_digest: "d",
    tree: "other",
    verdict: "accepted",
    required: [],
    rechecks: [{ key, current: failed, state: "open", reason: "still fails" }],
    self: empty,
    independent: empty,
  };
  const check = (record: unknown) =>
    recordProblem(".", { reviews: [first, record] });
  assert.equal(check(next)?.reason, "review-inconsistent");
  assert.equal(check({ ...next, rechecks: [] })?.reason, "review-inconsistent");
  assert.equal(
    check({
      ...next,
      rechecks: [
        { key, current: { verdict: "passes", output: "" }, state: "fixed" },
      ],
    }),
    null,
  );
  const unrunnable = {
    key,
    state: "unrunnable",
    current: { verdict: "unrunnable", reason: "timeout", output: "" },
  };
  const vote = (state: string) => ({
    ...empty,
    previous: [{ key, state, reason: "checked" }],
  });
  assert.equal(
    check({
      ...next,
      rechecks: [unrunnable],
      self: vote("open"),
      independent: vote("fixed"),
    })?.reason,
    "review-inconsistent",
  );
  assert.equal(
    check({
      ...next,
      rechecks: [unrunnable],
      self: vote("fixed"),
      independent: vote("withdrawn"),
    }),
    null,
  );
});

test("a round without fresh assessments can carry only the original unresolved targets", () => {
  const first = requiredReview();
  const original = first.required[0];
  const empty = { findings: [], treatments: [], previous: [] };
  const next = {
    round: 2,
    issue_digest: "d",
    tree: "other",
    verdict: "rejected",
    self: empty,
    independent: empty,
    rechecks: [
      {
        key: original.key,
        current: failed,
        state: "open",
        reason: "still fails",
      },
    ],
  };
  const retained = {
    ...original,
    reopened: [{ side: "launch", reason: "still fails" }],
  };
  const check = (required: object[]) =>
    recordProblem(".", { reviews: [first, { ...next, required }] });
  assert.equal(check([retained]), null);
  assert.equal(
    check([{ ...retained, condition: "other()" }])?.reason,
    "review-inconsistent",
  );
  assert.equal(
    check([retained, { ...retained, key: "2-self-1" }])?.reason,
    "review-inconsistent",
  );
});
