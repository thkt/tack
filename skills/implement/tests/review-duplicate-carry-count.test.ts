import test from "node:test";
import assert from "node:assert/strict";
import { convergenceStop } from "../scripts/review-history.ts";
import { finding, failed } from "./_evidence.ts";
test("an agreed duplicate of a carried finding is not a third new counterexample", () => {
  const item = (key: string) => ({
    ...finding,
    key,
    basis: "quoted",
    current: failed,
    base: failed,
    reopened: [],
  });
  const prior = (round: number) => ({
    round,
    issue_digest: "d",
    required: [item(round + "-self-1")],
  });
  const third = {
    round: 3,
    issue_digest: "d",
    required: [
      {
        ...item("2-self-1"),
        reopened: [{ side: "launch" as const, reason: "still fails" }],
      },
      item("3-independent-1"),
    ],
    evidence: [
      { key: "2-self-1", identity: "2-self-1" },
      { key: "3-independent-1", identity: "2-self-1" },
    ],
  };
  const distinct = { ...third, evidence: [] };
  assert.equal(
    convergenceStop(".", { reviews: [prior(1), prior(2), distinct] }, distinct)
      ?.kind,
    "stop",
  );
  assert.equal(
    convergenceStop(".", { reviews: [prior(1), prior(2), third] }, third),
    null,
  );
  const otherLine = {
    ...prior(2),
    required: [{ ...item("2-self-1"), quote: "Other line" }],
  };
  const later = {
    ...third,
    round: 4,
    required: [third.required[0], item("4-independent-1")],
    evidence: [
      third.evidence[0],
      { key: "4-independent-1", identity: "2-self-1" },
    ],
  };
  assert.equal(
    convergenceStop(
      ".",
      { reviews: [prior(1), otherLine, prior(3), later] },
      later,
    ),
    null,
  );
});
