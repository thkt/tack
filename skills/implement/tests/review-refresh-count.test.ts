import assert from "node:assert/strict";
import test from "node:test";
import { convergenceStop } from "../scripts/review-history.ts";
import { effective } from "../scripts/decisions.ts";
import { finding, failed } from "./_evidence.ts";

const entry = (round: number) => ({
  ...finding,
  key: round + "-self-1",
  basis: "quoted",
  current: failed,
  base: failed,
  reopened: [],
});
const prior = (round: number) => ({
  round,
  issue_digest: "d",
  required: [entry(round)],
});
const third = {
  round: 3,
  issue_digest: "d",
  pending: [entry(3)],
  required: [],
};
const last = {
  ...third,
  round: 4,
  refreshed: [{ key: "3-self-1" }],
  decisions: [
    { key: "3-self-1", judgment: "require", reason: "already agreed" },
  ],
};
test("confirmation after a tree refresh counts the originating round", () => {
  const stop = convergenceStop(
    ".",
    { reviews: [prior(1), prior(2), third, last] },
    effective(last),
  );
  assert.ok(
    stop?.kind === "stop" && stop.detail.includes("round 3 (3-self-1)"),
  );
});
test("a second counterexample in the originating round is not another round", () => {
  const another = {
    ...third,
    required: [{ ...entry(3), key: "3-independent-1" }],
  };
  assert.equal(
    convergenceStop(
      ".",
      { reviews: [prior(1), { ...prior(2), required: [] }, another, last] },
      effective(last),
    ),
    null,
  );
});

test("a fresh fourth-round counterexample counts separately from the refreshed third round", () => {
  const current = { ...last, required: [entry(4)] };
  const stop = convergenceStop(
    ".",
    { reviews: [prior(1), { ...prior(2), required: [] }, third, current] },
    effective(current),
  );
  assert.ok(stop?.kind === "stop");
  assert.match(stop.detail, /round 1 .*round 3 .*round 4/);
});
