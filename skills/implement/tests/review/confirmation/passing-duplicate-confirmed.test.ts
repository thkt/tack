import test from "node:test";
import assert from "node:assert/strict";
import { finding, missing, optional } from "../_evidence.ts";
import { answer } from "../_panel.ts";
import { tokenFor } from "../../../scripts/review/evidence.ts";
import {
  decisionHistory,
  tracked,
  confirmationsOf,
  effective,
  project,
  decisionTarget,
  sealPanel,
} from "../../../scripts/review/decisions.ts";
import { sha256 } from "../../../scripts/launch-state.ts";
import { recordProblem } from "../../../scripts/review/history.ts";
test("a disagreement about duplication cannot make passing proofs repairable", () => {
  const check = {
    ...missing.self.treatments[0],
    current: { verdict: "passes" as const, output: "ok" },
    treatment: "not-shown" as const,
  };
  const side = { findings: [finding], treatments: [check] };
  const source = { ...missing, self: side, independent: side };
  const cases = (["self", "independent"] as const).map((side) => ({
    key: "1-" + side + "-1",
    origin: "new" as const,
    side,
    finding,
    check,
  }));
  const phase = "initial" as const;
  const initialVotes = cases.map((c) =>
    answer({ ...c, token: tokenFor("d", phase, c) }, optional),
  );
  const stages = [
    {
      phase,
      cases,
      votes: {
        self: initialVotes,
        independent: [
          initialVotes[0],
          { ...initialVotes[1], duplicate: cases[0].key },
        ],
      },
    },
  ];
  const panel = { context: "d", lines: [finding.quote], scope: {}, stages };
  const r = { ...source, panel, ...project(panel, [], source) };
  const saved = { ...r, panel_seal: sealPanel(".", {}, r) };
  const key = cases[1].key,
    judgment = "require",
    reason = "the contract applies",
    target = decisionTarget(".", {}, saved);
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
  assert.equal(recordProblem(".", { reviews: [done] }), null);
  assert.deepEqual(effective(done).repairable, []);
  assert.deepEqual(
    effective(done).unverified.map((item) => item.key),
    [key],
  );
  assert.equal(
    tracked(done, "d").find((item) => item.key === key)?.origin,
    "required",
  );
  assert.deepEqual(
    confirmationsOf([done], "d").map((ref) => ref.key),
    [key],
  );
  const next = tracked(done, "d").map((t) => ({ ...t, check }));
  const resolved = {
    ...missing.independent,
    previous: [
      {
        key,
        state: "fixed",
        reason: "The implementation meets the confirmed expectation",
      },
    ],
  };
  const votes = next.map((c) =>
    answer(
      { ...c, token: tokenFor("next", "initial", c) },
      "prior_candidates" in c && c.prior_candidates
        ? { ...optional, separation: "Different execution paths verified" }
        : optional,
    ),
  );
  const verified = {
    context: "next",
    lines: [finding.quote],
    scope: {},
    monitored: [],
    stages: [
      {
        phase: "initial" as const,
        cases: next,
        votes: { self: votes, independent: votes },
      },
    ],
  };
  const src = {
    round: 2,
    issue_digest: "d",
    tree: "next",
    self: resolved,
    independent: resolved,
  };
  const second = { ...src, panel: verified, ...project(verified, [done], src) };
  const sealed = { ...second, panel_seal: sealPanel(".", {}, second) };
  assert.equal(
    recordProblem(".", {
      reviews: [done, { ...sealed, ...decisionHistory([done], sealed) }],
    }),
    null,
  );
  assert.equal(second.verdict, "accepted");
});
