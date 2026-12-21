import test from "node:test";
import assert from "node:assert/strict";
import { finding, missing } from "./_evidence.ts";
import { answer } from "./_panel.ts";
import { tokenFor } from "../scripts/evidence.ts";
import { project, sealPanel, decisionProblem } from "../scripts/decisions.ts";
test("invalid agreement boundaries cannot erase pending questions", () => {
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
    issue_digest: "d",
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
  const stored = { issue_digest: "d", reviews: [first, clean] };
  const b = { after: 1, issue_digest: "B", rereads: 0 };
  const a = { ...b, issue_digest: "d" };
  for (const agreement_changes of [
    [a],
    [b],
    [b, b, a],
    [{ ...b, after: 3 }, a],
    [{ ...b, rereads: 1 }, a],
  ]) {
    assert.equal(
      decisionProblem(".", { ...stored, agreement_changes })?.reason,
      "review-inconsistent",
    );
  }
  assert.equal(
    decisionProblem(".", { ...stored, agreement_changes: [b, a] }),
    null,
  );
});
