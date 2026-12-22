import test from "node:test";
import assert from "node:assert/strict";
import { finding, failed } from "./_evidence.ts";
import { convergenceStop } from "../scripts/review-history.ts";
test("a separated counterexample restores its own eligible round", () => {
  const item = (key: string) => ({
    ...finding,
    key,
    basis: "quoted",
    current: failed,
    base: failed,
    reopened: [],
  });
  const [a, b, c] = ["1-self-1", "2-self-1", "3-self-1"].map(item);
  const r = (round: number, required: unknown[], evidence: unknown[] = []) => ({
    round,
    issue_digest: "d",
    required,
    evidence,
  });
  const merged = [
    r(1, [a]),
    r(2, [b]),
    r(
      3,
      [b, c],
      [
        { key: b.key, identity: b.key },
        { key: c.key, identity: b.key },
      ],
    ),
  ];
  assert.equal(convergenceStop(".", { reviews: merged }, merged[2]), null);
  const carry = { ...merged[2], round: 4 };
  assert.equal(
    convergenceStop(".", { reviews: [...merged, carry] }, carry),
    null,
  );
  const split = r(
    4,
    [b, c],
    [
      { key: b.key, identity: b.key },
      { key: c.key, identity: c.key },
    ],
  );
  const stop = convergenceStop(".", { reviews: [...merged, split] }, split);
  assert.ok(
    stop?.kind === "stop" &&
      stop.reason === "not-settling" &&
      stop.detail.includes("round 3 (3-self-1)"),
  );
});
