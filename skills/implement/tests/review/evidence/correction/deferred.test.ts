import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { answer, emptyProof } from "../../fixtures/panel.ts";
import { finding, missing, optional } from "../../fixtures/evidence.ts";
import { project, sealPanel } from "../../../../scripts/review/decisions.ts";
import { tracked } from "../../../../scripts/review/findings.ts";
import {
  tokenFor,
  type Stage,
  type Report,
  type Vote,
} from "../../../../scripts/review/evidence.ts";
test("a deferred executable correction cannot disappear because the original proof was none", () => {
  const check = { ...missing.self.treatments[0], current: null, base: null };
  const item = {
    key: "1-self-1",
    origin: "new" as const,
    side: "self" as const,
    finding: { ...finding, proof: emptyProof },
    check,
  };
  const stage = (phase: Stage["phase"], c: Report, a: Partial<Vote>, b = a) => {
    const vote = (x: Partial<Vote>) => [
      answer({ ...c, token: tokenFor("d", phase, c) }, x),
    ];
    return {
      phase,
      cases: [c],
      votes: { self: vote(a), independent: vote(b) },
    };
  };
  const source = {
    ...missing,
    self: { findings: [item.finding], treatments: [check] },
  };
  const panel = {
    context: "d",
    lines: [finding.quote],
    scope: {},
    monitored: [],
    stages: [
      stage(
        "initial",
        item,
        { judgment: "invalid-proof", correction: finding.proof },
        {
          judgment: "invalid-proof",
          correction: { ...finding.proof, path: "other.test.ts" },
        },
      ),
    ],
  };
  const r = { ...source, panel, ...project(panel, [], source) };
  const first = { ...r, panel_seal: sealPanel(".", {}, r) };
  assert.equal(first.verdict, "rejected");
  assert.ok(first.evidence);
  assert.equal(first.evidence[0].needs_correction, true);
  const next = { ...tracked(first, "d")[0], check };
  const second = { ...panel, stages: [stage("initial", next, optional)] };
  const src = {
    round: 2,
    tree: "new",
    issue_digest: "d",
    self: missing.independent,
    independent: missing.independent,
  };
  const result = { ...src, panel: second, ...project(second, [first], src) };
  const saved = { ...result, panel_seal: sealPanel(".", {}, result) };
  assert.equal(replayProblem({ reviews: [first, saved] }), null);
  assert.equal(result.verdict, "rejected");
  const corrected = {
    ...next,
    finding,
    check: {
      ...missing.self.treatments[0],
      current: { verdict: "passes" as const, output: "ok" },
      treatment: "not-shown" as const,
    },
  };
  const verified = {
    ...panel,
    stages: [
      stage("initial", next, {
        judgment: "invalid-proof",
        correction: finding.proof,
      }),
      stage("verification", corrected, optional),
    ],
  };
  assert.equal(project(verified, [first], src).verdict, "accepted");
});
