import test from "node:test";
import assert from "node:assert/strict";
import { finding, missing, optional } from "./_evidence.ts";
import { answer } from "./_panel.ts";
import { tokenFor } from "../scripts/evidence.ts";
import { effective, project, decisionTarget, sealPanel } from "../scripts/decisions.ts";
import { sha256 } from "../scripts/launch-state.ts";
import { recordProblem } from "../scripts/rounds.ts";
test("a disagreement about duplication cannot make passing proofs repairable", () => {
  const check = { ...missing.self.treatments[0], current: { verdict: "passes" as const, output: "ok" }, treatment: "not-shown" as const };
  const side = { findings: [finding], treatments: [check] };
  const source = { ...missing, self: side, independent: side };
  const cases = (["self", "independent"] as const).map((side) => ({ key: "1-" + side + "-1", origin: "new" as const, side, finding, check }));
  const stages = (["initial", "reconsider"] as const).map((phase) => {
    const votes = cases.map((c) => answer({ ...c, token: tokenFor("d", phase, c) }, optional));
    return { phase, cases, votes: { self: votes, independent: [votes[0], { ...votes[1], duplicate: cases[0].key }] } };
  });
  const panel = { context: "d", lines: [finding.quote], scope: {}, stages };
  const r = { ...source, panel, ...project(panel, [], source) };
  const saved = { ...r, panel_seal: sealPanel(".", {}, r) };
  const key = cases[1].key,
    judgment = "require",
    reason = "the contract applies",
    target = decisionTarget(".", {}, saved);
  const done = { ...saved, decisions: [{ target, key, judgment, reason, seal: sha256(JSON.stringify([target, key, judgment, reason])) }] };
  assert.equal(recordProblem(".", { reviews: [done] }), null);
  assert.deepEqual(effective(done).repairable, []);
});
