import test from "node:test";
import assert from "node:assert/strict";
import {
  project,
  effective,
  sealPanel,
  decisionTarget,
} from "../scripts/decisions.ts";
import { tokenFor } from "../scripts/evidence.ts";
import { finding, missing, required, optional } from "./_evidence.ts";
import { answer } from "./_panel.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { sha256 } from "../scripts/launch-state.ts";
test("confirming a disputed duplicate does not turn a valid passing proof into a repair target", () => {
  const checks = [
    {
      ...missing.self.treatments[0],
      current: { verdict: "passes" as const, output: "ok" },
      treatment: "not-shown" as const,
    },
    missing.self.treatments[0],
  ];
  const cases = checks.map((check, i) => ({
    key: "1-self-" + (i + 1),
    side: "self" as const,
    finding: {
      ...finding,
      proof: { ...finding.proof, path: i ? "second.test.ts" : "first.test.ts" },
    },
    origin: "new" as const,
    check,
  }));
  const panel = {
    context: "x",
    lines: [finding.quote],
    scope: {},
    stages: (["initial", "reconsider"] as const).map((phase) => {
      const votes = cases.map((c, i) =>
        answer(
          { ...c, token: tokenFor("x", phase, c) },
          i ? { ...required, duplicate: cases[0].key } : optional,
        ),
      );
      return { phase, cases, votes: { self: votes, independent: votes } };
    }),
  };
  const source = {
    ...missing,
    self: { findings: cases.map((c) => c.finding), treatments: checks },
  };
  const r = { ...source, panel, ...project(panel, [], source) };
  const record = { ...r, panel_seal: sealPanel(".", {}, r) };
  const target = decisionTarget(".", {}, record),
    key = cases[1].key,
    judgment = "require",
    reason = "already agreed";
  const saved = {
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
  assert.equal(recordProblem(".", { reviews: [saved] }), null);
  assert.equal(
    effective(saved).repairable.some(
      (item) => (item.current as { verdict: string }).verdict === "passes",
    ),
    false,
  );
  const restored = effective(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(
    restored.repairable.map((item) => item.key),
    [key],
  );
  assert.deepEqual(
    restored.required.map((item) => item.key),
    [key],
  );
  assert.deepEqual(restored.pending, []);
});
