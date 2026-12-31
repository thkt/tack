import test from "node:test";
import assert from "node:assert/strict";
import { convergenceStop } from "../../../scripts/review/history.ts";
import { finding, failed, missing } from "../fixtures/evidence.ts";
test("an agreement change without an intervening review ends the old period", () => {
  const { evidence: _, ...f } = finding;
  const reviews = [1, 2, 5].map((n, i) => ({
    round: i + 1,
    at: new Date(n * 1000).toISOString(),
    self: { ...missing.self, findings: [f] },
    independent: missing.independent,
    tree: "t" + n,
    issue_digest: "A",
    verdict: "rejected",
    required: [
      {
        ...f,
        key: "1-self-1",
        basis: "quoted",
        side: "self" as const,
        current: failed,
        base: failed,
        reopened: [],
      },
    ],
    rechecks: i
      ? [
          {
            key: i + "-self-1",
            current: { verdict: "passes" as const, output: "ok" },
            state: "fixed" as const,
          },
        ]
      : [],
  }));
  const repairs = [1, 2].map((review_round) => ({
    review_round,
    targets: ["1-self-1"],
    changed: true,
  }));
  const control = convergenceStop({ reviews, repairs });
  assert.ok(control?.kind === "stop" && control.reason === "not-converging");
  assert.equal(
    convergenceStop({
      repairs,
      reviews,
      agreement_changes: [
        { after: 2, rereads: 0, issue_digest: "B" },
        { after: 2, rereads: 0, issue_digest: "A" },
      ],
    }),
    null,
  );
});
