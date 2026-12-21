import test from "node:test";
import assert from "node:assert/strict";
import { finding, missing } from "./_evidence.ts";
import { answer } from "./_panel.ts";
import { tokenFor } from "../scripts/evidence.ts";
import {
  project,
  sealPanel,
  tracked,
  decisionProblem,
} from "../scripts/decisions.ts";
test("a clean review after re-agreement can supersede an old pending question", () => {
  const item = {
    key: "1-self-1",
    side: "self" as const,
    origin: "new" as const,
    finding,
    check: missing.self.treatments[0],
  };
  const v = answer({ ...item, token: tokenFor("d", "initial", item) });
  const panel = {
    context: "d",
    lines: [finding.quote],
    scope: {},
    stages: [
      {
        phase: "initial" as const,
        cases: [item],
        votes: { self: [v], independent: [v] },
      },
    ],
  };
  const r = { ...missing, panel, ...project(panel, [], missing) };
  const first = { ...r, panel_seal: sealPanel(".", {}, r) };
  const clean = {
    round: 2,
    issue_digest: "new",
    self: missing.independent,
    independent: missing.independent,
    tree: "other",
    required: [],
    verdict: "accepted",
    rechecks: [],
  };
  assert.equal(decisionProblem(".", { reviews: [first] }), null);
  assert.equal(
    decisionProblem(".", { reviews: [first, { ...clean, issue_digest: "d" }] })
      ?.reason,
    "review-inconsistent",
  );
  const restored = {
    reviews: [first, { ...clean, issue_digest: "d" }],
    agreement_changes: [
      { after: 1, issue_digest: "new" },
      { after: 1, issue_digest: "d" },
    ],
  };
  assert.equal(decisionProblem(".", restored), null);
  assert.deepEqual(tracked(first, "new"), []);
  assert.equal(decisionProblem(".", { reviews: [first, clean] }), null);
});
