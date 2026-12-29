import assert from "node:assert/strict";
import test from "node:test";
import {
  auditCases,
  decideAudit,
  type AuditInput,
} from "../../scripts/verification/audit.ts";

const path = "one.test.ts";
const run = (failed: boolean) => [
  {
    path,
    cases: ["outside", "boundary"].map((name, i) => ({
      name,
      skipped: false,
      failed: !i || failed,
    })),
  },
];
const input: AuditInput = {
  cases: auditCases(run(true), run(false), run(false), [path]),
  conditions: [{ clause: "boundary", method: "test" }],
  changes: [{}],
};
const row = (id: number, verdict: string) => ({
  id,
  verdict,
  evidence: verdict + " evidence",
});
const reply = {
  conditions: [{ ...row(0, "implementation"), caseIds: [1] }],
  changes: [row(0, "preserved")],
  failures: [row(0, "shared"), row(1, "implementation")],
  evidence: "measured",
};
test("case ids isolate confirmed defects from shared failures in the same file", () => {
  assert.deepEqual(
    input.cases.map((c) => c.status),
    ["FFF", "PPF"],
  );
  const result = decideAudit(input, reply);
  assert.equal(result?.outcome, "repair");
  assert.deepEqual(result?.defects, [
    "condition 0: implementation evidence",
    'case 1 ["one.test.ts","","boundary"]: implementation evidence',
  ]);
  assert.equal(
    decideAudit(
      {
        ...input,
        cases: auditCases(run(false), run(false), run(false), [path]),
      },
      {
        ...reply,
        conditions: [{ ...row(0, "test"), caseIds: [1] }],
        failures: [row(0, "shared")],
      },
    )?.outcome,
    "shared",
  );
});
test("incomplete, duplicate, unsupported or contradictory answers cannot authorize review", () => {
  for (const changes of [
    [],
    [row(1, "preserved")],
    [row(0, "preserved"), row(0, "preserved")],
    [{ ...row(0, "preserved"), evidence: " " }],
  ])
    assert.equal(decideAudit(input, { ...reply, changes }), null);
  for (const failures of [
    [],
    [row(0, "shared"), row(0, "shared")],
    [row(0, "shared"), row(1, "shared")],
  ])
    assert.equal(decideAudit(input, { ...reply, failures }), null);
  for (const condition of [
    { ...row(0, "code"), caseIds: [1] },
    { ...row(0, "test"), caseIds: [1] },
    { ...row(0, "implementation"), caseIds: [0, 1] },
    { ...row(0, "implementation"), caseIds: [] },
  ])
    assert.equal(
      decideAudit(input, { ...reply, conditions: [condition] }),
      null,
    );
  assert.equal(
    decideAudit(input, { ...reply, changes: [row(0, "weakened")] })?.outcome,
    "verification",
  );
});
test("passing tests cannot resolve an outstanding complexity defect by omission", () => {
  const cases = input.cases.map((c) => ({ ...c, status: "PPP" }));
  const state: AuditInput = {
    ...input,
    cases,
    conditions: [...input.conditions, { method: "code", clause: "complexity" }],
  };
  const conditions = [{ ...row(0, "test"), caseIds: [0, 1] }];
  const pass = { ...reply, failures: [], conditions };
  assert.equal(decideAudit(state, pass), null);
  for (const [verdict, outcome] of [
    ["code", "review"],
    ["implementation", "repair"],
    ["unknown", "unknown"],
  ]) {
    assert.equal(
      decideAudit(state, {
        ...pass,
        conditions: [...conditions, { ...row(1, verdict), caseIds: [] }],
      })?.outcome,
      outcome,
    );
  }
});
