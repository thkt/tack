import test from "node:test";
import assert from "node:assert/strict";
import {
  project,
  tracked,
  effective,
  sealPanel,
  decisionTarget,
  decisionHistory,
  confirmationsOf,
} from "../../../../scripts/review/decisions.ts";
import { recordProblem } from "../../../../scripts/review/history.ts";
import { finding, missing } from "../../fixtures/evidence.ts";
import { answer, emptyProof } from "../../fixtures/panel.ts";
import {
  type Report,
  type Vote,
  tokenFor,
} from "../../../../scripts/review/evidence.ts";
import { sha256 } from "../../../../scripts/launch/state.ts";
test("an unchanged contract question already answered by a person is not asked again", () => {
  const check = {
      current: null,
      base: null,
      quote_valid: true,
      treatment: "quoted" as const,
    },
    key = "1-self-1",
    f = { ...finding, proof: emptyProof };
  function add(
    c: Report,
    source: Record<string, unknown>,
    h: unknown[],
    choice: Partial<Vote> = {},
  ): Record<string, unknown> {
    const v = answer({ ...c, token: tokenFor("d", "initial", c) }, choice);
    const panel = {
      context: "d",
      lines: [finding.quote],
      scope: {},
      monitored: [],
      stages: [
        {
          phase: "initial" as const,
          cases: [c],
          votes: { self: [v], independent: [v] },
        },
      ],
    };
    const r = { ...source, panel, ...project(panel, h, source) };
    const sealed = { ...r, panel_seal: sealPanel(".", {}, r) };
    return { ...sealed, ...decisionHistory(h, sealed) };
  }
  const a = add(
    { key, origin: "new" as const, side: "self" as const, finding: f, check },
    { ...missing, self: { findings: [f], treatments: [check] } },
    [],
  );
  const target = decisionTarget(".", {}, a),
    reason = "2 is required for read(null)",
    judgment = "require";
  a.decisions = [
    {
      target,
      key,
      reason,
      judgment,
      seal: sha256(JSON.stringify([target, key, judgment, reason])),
    },
  ];
  const side = {
    ...missing.independent,
    previous: [{ key, state: "open", reason: "unchanged" }],
  };
  const b = add(
    { ...tracked(a, "d")[0], check },
    { round: 2, issue_digest: "d", tree: "b", self: side, independent: side },
    [a],
    { question_answered: true },
  );
  assert.equal(recordProblem(".", { reviews: [a, b] }), null);
  assert.equal(confirmationsOf([a, b], "d").length, 1);
  assert.deepEqual(effective(b).pending, []);
  assert.deepEqual(
    effective(b).repairable.map((item) => item.key),
    [key],
  );
  const question = "Was the actual implementation measured?";
  for (const valid of [true, false]) {
    const changed = add(
      { ...tracked(a, "d")[0], check },
      { round: 2, issue_digest: "d", tree: "b", self: side, independent: side },
      [a],
      { question, question_answered: false, valid },
    );
    assert.equal(recordProblem(".", { reviews: [a, changed] }), null);
    assert.deepEqual(
      effective(changed).pending.map((x) => x.question),
      [question],
    );
    assert.deepEqual(effective(changed).repairable, []);
  }
});
