import test from "node:test";
import assert from "node:assert/strict";
import { recordProblem } from "../scripts/review-history.ts";
import { finding, failed } from "./_evidence.ts";
test("an unrunnable legacy recheck cannot erase both reviewers open judgments", () => {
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
  const side = {
    findings: [],
    treatments: [],
    previous: [{ key, state: "open", reason: "still wrong" }],
  };
  const second = {
    round: 2,
    issue_digest: "d",
    tree: "b",
    verdict: "accepted",
    required: [],
    self: side,
    independent: side,
    rechecks: [
      {
        key,
        state: "unrunnable",
        current: { verdict: "unrunnable", reason: "timeout", output: "" },
        reason: "timeout",
      },
    ],
  };
  assert.equal(
    recordProblem(".", { reviews: [first, second] })?.reason,
    "review-inconsistent",
  );
});

test("without a proof an independent open vote requires a carry alongside fresh findings", () => {
  const key = "1-self-1";
  const entry = {
    ...finding,
    key,
    side: "self",
    proof: { kind: "none", path: "", rule: "", content: "" },
    current: null,
    base: null,
    basis: "quoted",
    reopened: [],
  };
  const first = {
    round: 1,
    tree: "a",
    issue_digest: "d",
    required: [entry],
    verdict: "rejected",
  };
  const fresh = { ...entry, key: "2-self-1" };
  const vote = (state: string) => ({
    previous: [{ key, state, reason: "checked" }],
  });
  const second = {
    round: 2,
    tree: "b",
    issue_digest: "d",
    verdict: "rejected",
    required: [fresh],
    self: vote("withdrawn"),
    independent: vote("open"),
  };
  const check = (changes: object) =>
    recordProblem(".", { reviews: [first, { ...second, ...changes }] });
  assert.equal(check({})?.reason, "review-inconsistent");
  assert.equal(check({ independent: vote("fixed") }), null);
  const carry = {
    ...entry,
    reopened: [{ side: "independent", reason: "checked" }],
  };
  assert.equal(check({ required: [carry, fresh] }), null);
  assert.equal(
    check({ required: [{ ...carry, proof: finding.proof }, fresh] })?.reason,
    "review-inconsistent",
  );
});
