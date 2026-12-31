import { replayProblem } from "../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { answer, emptyProof } from "../fixtures/answers.ts";
import { finding, missing, required } from "../fixtures/evidence.ts";
import { project } from "../../../scripts/review/verdict.ts";
import { sealPanel } from "../../../scripts/review/records.ts";
import { decisionTarget } from "../../../scripts/review/decisions.ts";
import { effective, tracked } from "../../../scripts/review/findings.ts";
import { tokenFor } from "../../../scripts/review/evidence.ts";
import { sha256 } from "../../../scripts/launch/state.ts";
test("a disputed duplicate cannot authorize conflicting repairs", () => {
  const cases = (["self", "independent"] as const).map((side, i) => ({
    side,
    key: "1-" + side + "-1",
    origin: "new" as const,
    finding: { ...finding, action: "return " + (i + 2), proof: emptyProof },
    check: {
      quote_valid: true,
      treatment: "quoted" as const,
      current: null,
      base: null,
    },
  }));
  const phase = "initial" as const;
  const evaluations = cases.map((c, i) =>
    answer(
      { ...c, token: tokenFor("d", phase, c) },
      { ...required, expected: String(i + 2) },
    ),
  );
  const stages = [
    {
      phase,
      cases,
      evaluations: [
        evaluations[0],
        { ...evaluations[1], duplicate: cases[0].key },
      ],
    },
  ];
  const panel = {
    context: "d",
    lines: [finding.quote],
    scope: {},
    stages,
    monitored: [],
  };
  const side = (c: (typeof cases)[number]) => ({
    findings: [c.finding],
    treatments: [c.check],
    previous: [],
  });
  const r = { ...missing, self: side(cases[0]), independent: side(cases[1]) };
  const p = { ...r, panel, ...project(panel, [], r) };
  const saved = { ...p, panel_seal: sealPanel(".", {}, p) };
  assert.equal(replayProblem({ reviews: [saved] }), null);
  const next = tracked(saved, "d").map((item) => ({
    ...item,
    check: cases[0].check,
  }));
  const fresh = {
    round: 2,
    issue_digest: "d",
    tree: "other",
    self: missing.independent,
    independent: missing.independent,
  };
  const reassess = (separation: string) => {
    const evaluations = next.map((c, i) =>
      answer(
        { ...c, token: tokenFor("d", "initial", c) },
        {
          ...required,
          expected: String(i + 2),
          separation: i ? separation : "",
        },
      ),
    );
    const stage = {
      phase: "initial" as const,
      cases: next,
      evaluations,
    };
    return effective(project({ ...panel, stages: [stage] }, [saved], fresh));
  };
  assert.equal(reassess("").pending.length, 2);
  assert.equal(
    reassess(
      "Distinct callers use separate contracts and affect different users",
    ).repairable.length,
    2,
  );
  const target = decisionTarget(".", {}, saved),
    key = cases[1].key,
    judgment = "require",
    reason = "3 is the agreed value";
  const done = {
    ...saved,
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
  const stored = JSON.parse(JSON.stringify({ reviews: [done] }));
  assert.equal(replayProblem(stored), null);
  assert.notDeepEqual(
    effective(stored.reviews[0]).repairable.map((i) => i.action),
    ["return 2", "return 3"],
  );
  assert.deepEqual(effective(saved).repairable, []);
  assert.deepEqual(effective(done).repairable, []);
  assert.deepEqual(
    effective(done).pending.map((x) => x.key),
    [cases[0].key],
  );
  const resolve = (judgment: string) => {
    const key = cases[0].key,
      reason = "3 applies",
      target = decisionTarget(".", {}, done);
    return {
      ...done,
      decisions: [
        ...done.decisions,
        {
          key,
          reason,
          judgment,
          target,
          seal: sha256(JSON.stringify([target, key, judgment, reason])),
        },
      ],
    };
  };
  assert.equal(
    replayProblem({ reviews: [resolve("require")] })?.reason,
    "review-inconsistent",
  );
  const resolved = resolve("waive");
  assert.equal(replayProblem({ reviews: [resolved] }), null);
  assert.deepEqual(
    effective(resolved).repairable.map((i) => i.action),
    ["return 3"],
  );
});
