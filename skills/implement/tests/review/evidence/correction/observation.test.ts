import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "../../fixtures/answers.ts";
import {
  finding,
  missing,
  optional,
  required,
} from "../../fixtures/evidence.ts";
import { project } from "../../../../scripts/review/verdict.ts";
import { sealPanel } from "../../../../scripts/review/records.ts";
import { tracked } from "../../../../scripts/review/findings.ts";
import {
  type Report,
  type Evaluation,
  type Stage,
  tokenFor,
} from "../../../../scripts/review/evidence.ts";
test("a correction cannot conceal contradictory initial measurements", () => {
  const check = missing.self.treatments[0],
    good = {
      ...check,
      current: { verdict: "passes" as const, output: "ok" },
      treatment: "not-shown" as const,
    };
  const stage = (
    phase: Stage["phase"],
    c: Report,
    choice: Partial<Evaluation>,
  ) => {
    const v = answer({ ...c, token: tokenFor("d", phase, c) }, choice);
    return { phase, cases: [c], evaluations: [v] };
  };
  const fresh = {
    key: "1-self-1",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check,
  };
  const initial = {
    context: "d",
    lines: [finding.quote],
    scope: {},
    monitored: [],
    stages: [stage("initial", fresh, required)],
  };
  const one = { ...missing, panel: initial, ...project(initial, [], missing) };
  const history = [{ ...one, panel_seal: sealPanel(".", {}, one) }];
  assert.equal(replayProblem({ reviews: history }), null);
  const src = {
    round: 2,
    tree: "b",
    issue_digest: "d",
    self: missing.independent,
    independent: missing.independent,
  };
  const t = tracked(one, "d")[0];
  const correction = { ...finding.proof, path: "corrected.test.ts" };
  function read(first: Report["check"], timeout = false) {
    const previous = timeout
      ? [{ key: t.key, state: "open", reason: "previous check timed out" }]
      : [];
    const side = { ...missing.independent, previous };
    const source = { ...src, self: side, independent: side };
    const c = {
      ...t,
      check: first,
      recheck: {
        key: t.key,
        current: timeout ? first.current! : check.current,
        state: timeout ? ("unrunnable" as const) : ("open" as const),
        reason: "fails",
      },
    };
    const fixed = {
      ...c,
      finding: { ...t.finding, proof: correction },
      check: good,
      recheck: {
        key: t.key,
        current: good.current,
        state: "fixed" as const,
        reason: "passes",
      },
    };
    const panel = {
      context: "d",
      lines: [finding.quote],
      scope: {},
      monitored: [],
      stages: [
        stage("initial", c, {
          judgment: "invalid-proof",
          correction,
        }),
        stage("verification", fixed, optional),
      ],
    };
    const r = { ...source, panel, ...project(panel, history, source) };
    return (
      r.verdict === "accepted" &&
      replayProblem({
        reviews: [...history, { ...r, panel_seal: sealPanel(".", {}, r) }],
      }) === null
    );
  }
  assert.equal(
    read(
      {
        ...check,
        current: { verdict: "unrunnable", reason: "timeout", output: "" },
      },
      true,
    ),
    true,
  );
  assert.equal(read(check), true);
  assert.throws(() => read(good), /Contradictory recheck 1-self-1/);
});
