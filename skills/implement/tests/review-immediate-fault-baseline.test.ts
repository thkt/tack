import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "./_panel.ts";
import { finding, missing, optional, failed } from "./_evidence.ts";
import { project, sealPanel } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import {
  tokenFor,
  type Stage,
  type Report,
  type Vote,
} from "../scripts/evidence.ts";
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
    choice: Partial<Vote>,
  ) => {
    const v = answer({ ...item, token: tokenFor("d", phase, item) }, choice);
    return { phase, cases: [item], votes: { self: [v], independent: [v] } };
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
  assert.equal(recordProblem(".", { reviews: [saved] }), null);
  assert.equal(record.verdict, "rejected");
  assert.deepEqual(record.evidence?.[0].pending_faults, [fault]);
});
