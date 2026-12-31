import test from "node:test";
import assert from "node:assert/strict";
import { project } from "../../../../scripts/review/decisions.ts";
import {
  tokenFor,
  type Report,
  type Vote,
  type Stage,
} from "../../../../scripts/review/evidence.ts";
import { answer } from "../../fixtures/panel.ts";
import { finding, missing, optional } from "../../fixtures/evidence.ts";
test("a final verification cannot accept an unexecuted fault request", () => {
  const report = {
    key: "1-self-1",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
  };
  const a = { ...finding.proof, path: "a.test.ts" },
    b = { ...a, path: "b.test.ts" };
  const phaseOf = (
    phase: Stage["phase"],
    c: Report,
    s: Partial<Vote>,
    i: Partial<Vote>,
  ) => {
    const vote = (choice: Partial<Vote>) => [
      answer({ ...c, token: tokenFor("d", phase, c) }, choice),
    ];
    return {
      phase,
      cases: [c],
      votes: { self: vote(s), independent: vote(i) },
    };
  };
  const revised: Report = {
    ...report,
    finding: { ...finding, proof: a },
    check: {
      ...report.check,
      current: { verdict: "passes", output: "" },
      treatment: "not-shown",
    },
  };
  const agreed = {
    ...optional,
    fault: { path: "queue.ts", before: "return 1", after: "return 2" },
  };
  const stages = [
    phaseOf(
      "initial",
      report,
      { judgment: "invalid-proof", correction: a },
      { judgment: "invalid-proof", correction: a },
    ),
    phaseOf("verification", revised, agreed, agreed),
  ];
  const result = project(
    { context: "d", lines: [finding.quote], scope: {}, stages },
    [],
    missing,
  );
  assert.equal(result.verdict, "rejected");
  assert.ok("pending" in result);
  assert.deepEqual(result.evidence[0].pending_faults, [agreed.fault]);
  assert.equal(result.pending[0].question, "");
  const finish = (vote: Partial<Vote>) =>
    project(
      {
        context: "d",
        lines: [finding.quote],
        scope: {},
        stages: stages.with(-1, phaseOf("verification", revised, vote, vote)),
      },
      [],
      missing,
    );
  assert.equal(finish(optional).verdict, "accepted");
  assert.equal(
    finish({ judgment: "invalid-proof", correction: b }).verdict,
    "rejected",
  );
});
