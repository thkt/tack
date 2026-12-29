import test from "node:test";
import assert from "node:assert/strict";
import { recordProblem } from "../../../../scripts/review/history.ts";
import {
  project,
  sealPanel,
  panelContext,
} from "../../../../scripts/review/decisions.ts";
import { tokenFor } from "../../../../scripts/review/evidence.ts";
import { answer } from "../../fixtures/panel.ts";
import { finding, failed, optional } from "../../fixtures/evidence.ts";
test("an accepted assessment is bound to the measured base", () => {
  const check = {
    current: failed,
    base: failed,
    treatment: "quoted" as const,
    quote_valid: true,
  };
  const source = {
    round: 1,
    tree: "tree",
    issue_digest: "d",
    self: { findings: [finding], treatments: [check] },
    independent: { findings: [], treatments: [] },
  };
  const stored = { base: "a".repeat(40) };
  const context = panelContext(".", stored, source);
  const item = {
    key: "1-self-1",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check,
  };
  const vote = answer(
    { ...item, token: tokenFor(context, "initial", item) },
    optional,
  );
  const panel = {
    context,
    lines: [finding.quote],
    scope: {},
    stages: [
      {
        phase: "initial" as const,
        cases: [item],
        votes: { self: [vote], independent: [vote] },
      },
    ],
  };
  const record = { ...source, panel, ...project(panel, [], source) };
  const reviews = [{ ...record, panel_seal: sealPanel(".", stored, record) }];
  assert.equal(recordProblem(".", { ...stored, reviews }), null);
  assert.equal(
    recordProblem(".", { base: "b".repeat(40), reviews })?.reason,
    "review-inconsistent",
  );
});
