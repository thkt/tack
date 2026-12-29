import { cleanReview } from "../dependency/fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { finding, missing } from "../fixtures/evidence.ts";
import { answer } from "../fixtures/panel.ts";
import { tokenFor } from "../../../scripts/review/evidence.ts";
import {
  project,
  sealPanel,
  decisionProblem,
} from "../../../scripts/review/decisions.ts";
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
  const clean = cleanReview("d");
  assert.equal(decisionProblem(".", { reviews: [first] }), null);
  assert.equal(
    decisionProblem(".", { reviews: [first, cleanReview("d")] })?.reason,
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
