import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "../../fixtures/answers.ts";
import { finding, missing, optional, failed } from "../../fixtures/evidence.ts";
import { appendReview, sealPanel } from "../../../../scripts/review/records.ts";
import { project } from "../../../../scripts/review/verdict.ts";
import {
  tokenFor,
  type Stage,
  type Report,
  type Evaluation,
} from "../../../../scripts/review/evidence.ts";
test("an immediate fault needs a passing normal control to demonstrate detection", () => {
  const c = {
    key: "1-self-1",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
  };
  const fault = { path: "queue.ts", before: "return 2", after: "return 1" };
  const stage = (
    phase: Stage["phase"],
    item: Report,
    choice: Partial<Evaluation>,
  ) => {
    const v = answer({ ...item, token: tokenFor("d", phase, item) }, choice);
    return { phase, cases: [item], evaluations: [v] };
  };
  const panel = {
    context: "d",
    lines: [finding.quote],
    scope: {},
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
  const record = { ...missing, panel, ...project(panel, [], missing) };
  const saved = { ...record, panel_seal: sealPanel(".", {}, record) };
  assert.equal(replayProblem({ reviews: [saved] }), null);
  const live = appendReview(".", {}, missing, {
    ...panel,
  });
  assert.equal(live.problem, null);
  assert.equal(live.saved.verdict, "rejected");
  assert.ok("evidence" in record);
  assert.deepEqual(live.saved.evidence, record.evidence);
  assert.equal(replayProblem(live.updated), null);
  assert.equal(record.verdict, "rejected");
  assert.deepEqual(record.evidence?.[0].pending_faults, [fault]);
});
