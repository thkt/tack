import { replayProblem } from "../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { decisionHistory, sealPanel } from "../../../scripts/review/records.ts";
import { decisionTarget } from "../../../scripts/review/decisions.ts";
import { project } from "../../../scripts/review/verdict.ts";
import {
  confirmationsOf,
  effective,
  tracked,
} from "../../../scripts/review/findings.ts";
import {
  finding,
  initialPanel,
  missing,
  optional,
  required,
} from "../fixtures/evidence.ts";
import { sha256 } from "../../../scripts/launch/state.ts";
import { answer } from "../fixtures/answers.ts";
import { tokenFor } from "../../../scripts/review/evidence.ts";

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
  const panel = initialPanel(cases, [
    optional,
    { ...required, duplicate: cases[0].key },
  ]);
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
  assert.equal(replayProblem({ reviews: [saved] }), null);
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

test("a duplicate with a conflicting expected result cannot make passing proofs repairable", () => {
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
  const initialEvaluations = cases.map((c) =>
    answer({ ...c, token: tokenFor("d", phase, c) }, optional),
  );
  const stages = [
    {
      phase,
      cases,
      evaluations: [
        initialEvaluations[0],
        { ...initialEvaluations[1], expected: "3", duplicate: cases[0].key },
      ],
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
  assert.equal(replayProblem({ reviews: [done] }), null);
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
  const evaluations = next.map((c) =>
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
        evaluations,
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
    replayProblem({
      reviews: [done, { ...sealed, ...decisionHistory(done, sealed) }],
    }),
    null,
  );
  assert.equal(second.verdict, "accepted");
});
