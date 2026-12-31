import test from "node:test";
import assert from "node:assert/strict";
import {
  disagrees,
  verificationKeys,
} from "../../../scripts/review/evidence.ts";
import { finding, missing } from "../fixtures/evidence.ts";
import { answer } from "../fixtures/panel.ts";
test("different proposed proof corrections need reconciliation", () => {
  const report = {
    key: "1-self-1",
    token: "x",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
  };
  const a = answer(report, {
    judgment: "invalid-proof",
    correction: finding.proof,
  });
  const b = answer(report, {
    judgment: "invalid-proof",
    correction: { ...finding.proof, content: "expect(other()).toBe(2)" },
  });
  assert.equal(disagrees({ self: [a], independent: [b] }, 0), true);
});
test("different targeted faults require exchange too", () => {
  const report = {
    key: "1-self-1",
    token: "x",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
  };
  const a = answer(report, {
    fault: { path: "queue.ts", before: "read(null)", after: "read(1)" },
  });
  const b = { ...a, fault: { ...a.fault, after: "read(2)" } };
  assert.equal(disagrees({ self: [a], independent: [b] }, 0), true);
  assert.equal(disagrees({ self: [b], independent: [b] }, 0), false);
});

test("verification follows both reviewers' links and prior candidates in both directions", () => {
  const cases = [
    "leader",
    "duplicate",
    "changed",
    "dependent",
    "candidate",
    "unrelated",
  ].map((key) => ({
    key,
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
    ...(key === "dependent" && { prior_dependencies: ["duplicate"] }),
    ...(key === "candidate" && { prior_candidates: ["dependent"] }),
  }));
  const votes = cases.map((item) => answer({ ...item, token: "x" }));
  votes[1].duplicate = "leader";
  votes[2].depends_on = ["leader"];
  const independent = structuredClone(votes);
  independent[2].correction = finding.proof;
  const stage = {
    phase: "initial" as const,
    cases,
    votes: { self: votes, independent },
  };
  assert.deepEqual(
    verificationKeys(stage),
    new Set(["leader", "duplicate", "changed", "dependent", "candidate"]),
  );
});
