import { replayProblem } from "../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { answer, emptyProof } from "../fixtures/answers.ts";
import { finding, missing, required } from "../fixtures/evidence.ts";
import {
  checkStage,
  classify,
  tokenFor,
} from "../../../scripts/review/evidence.ts";
import { decisionTarget } from "../../../scripts/review/decisions.ts";
import { project, targetOf } from "../../../scripts/review/verdict.ts";
import { sealPanel } from "../../../scripts/review/records.ts";
import {
  confirmationsOf,
  effective,
} from "../../../scripts/review/findings.ts";
import { sha256 } from "../../../scripts/launch/state.ts";

test("confirming one disputed expectation cannot authorize both contradictory repairs", () => {
  const cases = (["self", "independent"] as const).map((side, i) => ({
    key: "1-" + side + "-1",
    side,
    origin: "new" as const,
    finding: { ...finding, action: "return " + (i + 2) },
    check: missing.self.treatments[0],
  }));
  const evaluations = cases.map((c, i) =>
    answer(
      { ...c, token: tokenFor("d", "initial", c) },
      {
        ...required,
        expected: String(i + 2),
        duplicate: i ? cases[0].key : "",
      },
    ),
  );
  const stage = {
    phase: "initial" as const,
    cases,
    evaluations,
  };
  checkStage(stage, "d", [finding.quote], []);
  const evidence = classify(stage);
  assert.deepEqual(
    evidence.map((e) => e.priority),
    ["pending", "pending"],
  );
  const pending = cases.map((c, i) =>
    targetOf(c.key, c.side, c.finding, c.check, evidence[i]),
  );
  const active = effective({
    pending,
    evidence,
    decisions: [
      {
        key: cases[0].key,
        judgment: "require",
        reason: "The agreed result is 2",
      },
    ],
  });
  assert.ok(!active.repairable.map((e) => e.action).includes("return 3"));
});

test("confirming one outcome cannot authorize its contradictory duplicate", () => {
  const cases = (["self", "independent"] as const).map((side, i) => ({
    key: "1-" + side + "-1",
    side,
    origin: "new" as const,
    finding: {
      ...finding,
      action: "return " + (2 + i),
      quote: "",
      proof: emptyProof,
    },
    check: {
      current: null,
      base: null,
      quote_valid: false,
      treatment: "unproven" as const,
    },
  }));
  const phase = "initial" as const;
  const evaluations = cases.map((c, i) =>
    answer(
      { ...c, token: tokenFor("d", phase, c) },
      {
        ...required,
        quote: "read(null) => " + (i + 2),
        expected: String(i + 2),
        duplicate: i ? cases[0].key : "",
      },
    ),
  );
  const stages = [{ phase, cases, evaluations: evaluations }];
  const panel = {
    context: "d",
    lines: stages[0].evaluations.map((v) => v.quote),
    scope: {},
    stages,
  };
  const source = {
    ...missing,
    ...Object.fromEntries(
      cases.map((c) => [
        c.side,
        { findings: [c.finding], treatments: [c.check] },
      ]),
    ),
  };
  const r = { ...source, panel, ...project(panel, [], source) };
  const record = { ...r, panel_seal: sealPanel(".", {}, r) };
  const target = decisionTarget(".", {}, record),
    key = cases[0].key,
    judgment = "require",
    reason = "2 applies";
  const done = {
    ...record,
    decisions: [
      {
        target,
        key,
        judgment,
        reason,
        seal: sha256(JSON.stringify([target, key, judgment, reason])),
      },
    ],
  };
  assert.equal(replayProblem({ reviews: [done] }), null);
  const restored = effective(JSON.parse(JSON.stringify(done)));
  assert.deepEqual(
    restored.required.map((item) => item.action),
    ["return 2"],
  );
  assert.deepEqual(
    restored.pending.map((item) => item.action),
    ["return 3"],
  );
  assert.deepEqual(restored.repairable, []);
  assert.deepEqual(
    confirmationsOf([done], "d").map((item) => item.key),
    [key],
  );
  const decideOther = (judgment: string, reason: string) => {
    const target = decisionTarget(".", {}, done);
    const key = cases[1].key;
    const seal = sha256(JSON.stringify([target, key, judgment, reason]));
    return {
      ...done,
      decisions: [...done.decisions, { target, key, judgment, reason, seal }],
    };
  };
  assert.equal(
    replayProblem({ reviews: [decideOther("require", "3 applies too")] })
      ?.reason,
    "review-inconsistent",
  );
  const resolved = decideOther("waive", "3 is outside the agreement");
  assert.equal(replayProblem({ reviews: [resolved] }), null);
  assert.deepEqual(
    effective(resolved).repairable.map((item) => item.action),
    ["return 2"],
  );
});
