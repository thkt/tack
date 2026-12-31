import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { project } from "../../../../scripts/review/verdict.ts";
import { sealPanel } from "../../../../scripts/review/records.ts";
import {
  tokenFor,
  type Stage,
  type Report,
  type Evaluation,
} from "../../../../scripts/review/evidence.ts";
import { answer } from "../../fixtures/answers.ts";
import { finding, missing, optional, failed } from "../../fixtures/evidence.ts";
test("an initial targeted fault needs a passing normal control", () => {
  const stage = (
    phase: Stage["phase"],
    c: Report,
    choice: Partial<Evaluation>,
  ) => {
    const v = answer({ ...c, token: tokenFor("d", phase, c) }, choice);
    return { phase, cases: [c], evaluations: [v] };
  };
  const fault = { path: "queue.ts", before: "return 2", after: "return 1" };
  const read = (current: NonNullable<Report["check"]["current"]>) => {
    const check = {
      ...missing.self.treatments[0],
      current,
      treatment:
        current.verdict === "passes"
          ? ("not-shown" as const)
          : ("quoted" as const),
    };
    const c = {
      key: "1-self-1",
      origin: "new" as const,
      side: "self" as const,
      finding,
      check,
    };
    const src = {
      ...missing,
      self: { findings: [finding], treatments: [check] },
    };
    const panel = {
      context: "d",
      scope: {},
      lines: [finding.quote],
      monitored: [],
      stages: [
        stage("initial", c, { ...optional, fault }),
        stage(
          "verification",
          { ...c, fault: { change: fault, result: failed } },
          optional,
        ),
      ],
    };
    const r = { ...src, panel, ...project(panel, [], src) };
    return (
      r.verdict === "accepted" &&
      replayProblem({
        reviews: [{ ...r, panel_seal: sealPanel(".", {}, r) }],
      }) === null
    );
  };
  assert.equal(read({ verdict: "passes" as const, output: "" }), true);
  assert.equal(read(failed), false);
  assert.equal(
    read({ verdict: "unrunnable", reason: "timeout", output: "" }),
    false,
  );
});
