import test from "node:test";
import assert from "node:assert/strict";
import { recordProblem, convergenceStop } from "../scripts/review-history.ts";
import { finding, failed, missing } from "./_evidence.ts";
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
        key: i + 1 + "-self-1",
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
  const rereads = ["B", "A"].map((issue_digest, i) => ({
    issue_digest,
    at: new Date((3 + i) * 1000).toISOString(),
    round: i + 1,
  }));
  assert.equal(recordProblem(".", { reviews, rereads }), null);
  assert.equal(convergenceStop(".", { reviews, rereads }, reviews[2]), null);
  const control = convergenceStop(
    ".",
    { reviews, rereads: rereads.slice(1) },
    reviews[2],
  );
  assert.ok(control?.kind === "stop" && control.reason === "not-settling");
  assert.equal(
    convergenceStop(
      ".",
      {
        reviews,
        agreement_changes: [
          { after: 2, issue_digest: "B" },
          { after: 2, issue_digest: "A" },
        ],
      },
      reviews[2],
    ),
    null,
  );
});
