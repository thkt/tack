import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { project } from "../../../../scripts/review/verdict.ts";
import { sealPanel } from "../../../../scripts/review/records.ts";
import { tracked } from "../../../../scripts/review/findings.ts";
import {
  tokenFor,
  type Stage,
  type Report,
  type Evaluation,
} from "../../../../scripts/review/evidence.ts";
import { answer } from "../../fixtures/answers.ts";
import { finding, missing, optional, failed } from "../../fixtures/evidence.ts";
test("a deferred fault can verify the unchanged passing proof", () => {
  const check = {
    ...missing.self.treatments[0],
    current: { verdict: "passes" as const, output: "ok" },
    treatment: "not-shown" as const,
  };
  const fault = { path: "queue.ts", before: "return 2", after: "return 1" };
  const stage = (phase: Stage["phase"], c: Report, a: Partial<Evaluation>) => {
    const vote = (x: Partial<Evaluation>) => [
      answer({ ...c, token: tokenFor("d", phase, c) }, x),
    ];
    return {
      phase,
      cases: [c],
      evaluations: vote(a),
    };
  };
  const c = {
    key: "1-self-1",
    side: "self" as const,
    origin: "new" as const,
    finding,
    check,
  };
  const source = {
    ...missing,
    self: { findings: [finding], treatments: [check] },
  };
  const panel = {
    context: "d",
    lines: [finding.quote],
    scope: {},
    monitored: [],
    stages: [
      stage("initial", c, {
        ...optional,
        fault: { ...fault, after: "return 3" },
      }),
      stage(
        "verification",
        {
          ...c,
          fault: { change: { ...fault, after: "return 3" }, result: failed },
        },
        { ...optional, fault },
      ),
    ],
  };
  const r = { ...source, panel, ...project(panel, [], source) };
  const saved = { ...r, panel_seal: sealPanel(".", {}, r) };
  assert.equal(saved.verdict, "rejected");
  const next = { ...tracked(saved, "d")[0], check };
  const verified = { ...next, fault: { change: fault, result: failed } };
  const second = {
    ...panel,
    stages: [
      stage("initial", next, { ...optional, fault }),
      stage("verification", verified, optional),
    ],
  };
  const src = {
    round: 2,
    issue_digest: "d",
    tree: "new",
    self: missing.independent,
    independent: missing.independent,
  };
  const omitted = { ...panel, stages: [stage("initial", next, optional)] };
  const held = { ...src, panel: omitted, ...project(omitted, [saved], src) };
  assert.equal(held.verdict, "rejected");
  assert.equal(
    replayProblem({
      reviews: [saved, { ...held, panel_seal: sealPanel(".", {}, held) }],
    }),
    null,
  );
  const missed = {
    ...verified,
    fault: { change: fault, result: check.current },
  };
  const undetected = {
    ...panel,
    stages: [second.stages[0], stage("verification", missed, optional)],
  };
  assert.throws(
    () => project(undetected, [saved], src),
    /Fault did not demonstrate detection/,
  );
  const other = { ...fault, after: "return 0" };
  const different = { ...verified, fault: { change: other, result: failed } };
  const unrelated = {
    ...panel,
    stages: [
      stage("initial", next, { ...optional, fault: other }),
      stage("verification", different, optional),
    ],
  };
  assert.equal(project(unrelated, [saved], src).verdict, "rejected");
  const failing = { ...next, check: missing.self.treatments[0] };
  const bothFail = {
    ...panel,
    stages: [
      stage("initial", failing, { ...optional, fault }),
      stage("verification", { ...failing, fault: verified.fault }, optional),
    ],
  };
  assert.equal(project(bothFail, [saved], src).verdict, "rejected");
  const result = project(second, [saved], src);
  const r2 = { ...src, panel: second, ...result };
  assert.equal(
    replayProblem({
      reviews: [saved, { ...r2, panel_seal: sealPanel(".", {}, r2) }],
    }),
    null,
  );
  assert.equal(result.verdict, "accepted");
});
