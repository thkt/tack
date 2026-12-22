import test from "node:test";
import assert from "node:assert/strict";
import { finding, missing } from "./_evidence.ts";
import { answer } from "./_panel.ts";
import { tokenFor } from "../scripts/evidence.ts";
import { project, sealPanel } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
test("a clean round after re-agreement still needs both complete reviews", () => {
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
    tree: "other",
    required: [],
    verdict: "accepted",
    rechecks: [],
    self: missing.independent,
    independent: missing.independent,
  };
  const check = (second: object) =>
    recordProblem(".", { reviews: [first, second] });
  assert.equal(check(clean), null);
  const { self, ...damaged } = clean;
  assert.equal(check(damaged)?.reason, "review-inconsistent");
  assert.equal(
    check({ ...clean, self: { ...self, treatments: [item.check] } })?.reason,
    "review-inconsistent",
  );
});
