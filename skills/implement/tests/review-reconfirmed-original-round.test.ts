import test from "node:test";
import assert from "node:assert/strict";
import { convergenceStop } from "../scripts/review-history.ts";
import { finding, failed } from "./_evidence.ts";
test("a required finding that becomes pending and is reconfirmed counts only once", () => {
  const entry = {
    key: "1-self-1",
    basis: "quoted",
    quote: "same",
    proof: finding.proof,
    current: failed,
    base: failed,
    reopened: [],
  };
  const reviews = [
    { round: 1, required: [entry] },
    {
      round: 2,
      required: [],
      pending: [entry],
      decisions: [
        { key: entry.key, judgment: "require", reason: "already agreed" },
      ],
    },
    { round: 3, required: [{ ...entry, key: "3-self-1" }] },
  ].map((r) => ({ ...r, issue_digest: "d" }));
  assert.equal(convergenceStop(".", { reviews }, reviews[2]), null);
  const fourth = {
    ...reviews[2],
    round: 4,
    required: [{ ...entry, key: "4-self-1" }],
  };
  const stop = convergenceStop(".", { reviews: [...reviews, fourth] }, fourth);
  assert.ok(
    stop?.kind === "stop" &&
      stop.detail?.includes("round 1 (1-self-1)") &&
      !stop.detail.includes("round 2"),
  );
});
