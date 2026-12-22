import test from "node:test";
import assert from "node:assert/strict";
import {
  confirmationsOf,
  effective,
  project,
  sealPanel,
  decisionTarget,
} from "../scripts/decisions.ts";
import { tokenFor } from "../scripts/evidence.ts";
import { answer, emptyProof } from "./_panel.ts";
import { finding, missing, required } from "./_evidence.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { sha256 } from "../scripts/launch-state.ts";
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
  const stages = (["initial", "reconsider"] as const).map((phase) => {
    const votes = cases.map((c, i) =>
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
    return { phase, cases, votes: { self: votes, independent: votes } };
  });
  const panel = {
    context: "d",
    lines: stages[0].votes.self.map((v) => v.quote),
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
  assert.equal(recordProblem(".", { reviews: [done] }), null);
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
    recordProblem(".", { reviews: [decideOther("require", "3 applies too")] })
      ?.reason,
    "review-inconsistent",
  );
  const resolved = decideOther("waive", "3 is outside the agreement");
  assert.equal(recordProblem(".", { reviews: [resolved] }), null);
  assert.deepEqual(
    effective(resolved).repairable.map((item) => item.action),
    ["return 2"],
  );
});
