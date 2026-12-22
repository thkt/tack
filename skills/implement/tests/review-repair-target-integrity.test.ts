import test from "node:test";
import assert from "node:assert/strict";
import { recordProblem, convergenceStop } from "../scripts/review-history.ts";
import { finding } from "./_evidence.ts";
import { emptyProof } from "./_panel.ts";
test("a repair claiming only an unknown target cannot erase a delivered attempt", () => {
  const key = "1-self-1",
    v = { key, state: "open", reason: "still wrong" };
  const reviews = [1, 2, 3].map((round) => {
    const side = {
      previous: round === 1 ? [] : [v],
      findings: [],
      treatments: [],
    };
    return {
      round,
      tree: "t" + round,
      issue_digest: "d",
      required: [
        {
          ...finding,
          key,
          side: "self" as const,
          basis: "quoted",
          proof: emptyProof,
          current: null,
          base: null,
          reopened:
            round === 1
              ? []
              : [
                  { side: "self" as const, reason: v.reason },
                  { side: "independent", reason: v.reason },
                ],
        },
      ],
      verdict: "rejected",
      self: side,
      independent: side,
      rechecks: [],
    };
  });
  const repairs = [1, 2].map((review_round) => ({
    review_round,
    targets: [key],
    changed: true,
  }));
  assert.equal(recordProblem(".", { reviews, repairs }), null);
  const result = convergenceStop(".", { reviews, repairs }, reviews[2]);
  assert.ok(result?.kind === "stop" && result.reason === "not-converging");
  const damaged = {
    reviews,
    repairs: [repairs[0], { ...repairs[1], targets: ["unknown"] }],
  };
  assert.equal(recordProblem(".", damaged)?.reason, "review-inconsistent");
  assert.equal(
    recordProblem(".", {
      reviews,
      repairs: [{ ...repairs[0], review_round: 0 }],
    })?.reason,
    "review-inconsistent",
  );
  for (const targets of [[], [key, key], null]) {
    assert.equal(
      recordProblem(".", { reviews, repairs: [{ ...repairs[0], targets }] })
        ?.reason,
      "review-inconsistent",
    );
  }
  assert.equal(
    recordProblem(".", {
      reviews,
      repairs: [{ review_round: 1, changed: true }],
    }),
    null,
  );
});
