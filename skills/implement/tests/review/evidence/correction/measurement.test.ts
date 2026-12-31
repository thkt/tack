import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { project } from "../../../../scripts/review/verdict.ts";
import { sealPanel } from "../../../../scripts/review/records.ts";
import {
  tokenFor,
  type Stage,
  type Report,
  type Evaluation,
} from "../../../../scripts/review/evidence.ts";
import { finding, missing, optional } from "../../fixtures/evidence.ts";
import { answer, emptyProof } from "../../fixtures/answers.ts";
test("a corrected executable proof cannot retain the absent measurements of the original report", () => {
  const check = {
    treatment: "quoted" as const,
    quote_valid: true,
    current: null,
    base: null,
  };
  const item = {
    key: "1-self-1",
    origin: "new" as const,
    side: "self" as const,
    finding: { ...finding, proof: emptyProof },
    check,
  };
  const stage = (
    phase: Stage["phase"],
    c: Report,
    choice: Partial<Evaluation>,
  ) => {
    const v = answer({ ...c, token: tokenFor("d", phase, c) }, choice);
    return { phase, cases: [c], evaluations: [v] };
  };
  const panel = {
    context: "d",
    lines: [finding.quote],
    scope: {},
    monitored: [],
    stages: [
      stage("initial", item, {
        judgment: "invalid-proof",
        correction: finding.proof,
      }),
      stage("verification", { ...item, finding }, optional),
    ],
  };
  const source = {
    ...missing,
    self: { findings: [item.finding], treatments: [check] },
  };
  const result = (
    current: Report["check"]["current"],
    base: Report["check"]["base"],
  ) => {
    const revised = {
      ...item,
      finding,
      check: { ...check, current, base, treatment: "not-shown" as const },
    };
    const updated = {
      ...panel,
      stages: [panel.stages[0], stage("verification", revised, optional)],
    };
    const record = {
      ...source,
      panel: updated,
      ...project(updated, [], source),
    };
    return { ...record, panel_seal: sealPanel(".", {}, record) };
  };
  const pass = { verdict: "passes" as const, output: "ok" };
  const valid = result(pass, pass);
  assert.equal(valid.verdict, "accepted");
  assert.equal(replayProblem({ reviews: [valid] }), null);
  const unavailable = {
    verdict: "unrunnable" as const,
    output: "",
    reason: "timeout" as const,
  };
  assert.equal(result(pass, unavailable).verdict, "accepted");
  for (const [current, base] of [
    [null, null],
    [pass, null],
    [null, pass],
    [pass, { ...unavailable, reason: "" as "timeout" }],
  ] as const)
    assert.throws(() => result(current, base), /measurement/);
  const damaged = { ...valid, panel, panel_seal: undefined };
  const { panel_seal: _, ...original } = damaged;
  assert.equal(
    replayProblem({
      reviews: [{ ...original, panel_seal: sealPanel(".", {}, original) }],
    })?.reason,
    "review-inconsistent",
  );
});
