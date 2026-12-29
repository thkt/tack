import {
  assessment as assessReport,
  required,
  missing,
  finding,
  failed,
} from "../../fixtures/evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../../../../scripts/review/history.ts";

test("a saved confirmed regression cannot be changed to optional without a decision", () => {
  const treatment = {
    treatment: "quoted" as const,
    quote_valid: true,
    current: failed,
    base: { verdict: "passes" as const, output: "ok" },
  };
  const assessment = assessReport(finding, treatment, {
    ...required,
    support: "regression",
  });
  assert.equal(assessment.priority, "required");
  const record = {
    ...missing,
    self: { ...missing.self, treatments: [treatment] },
    evidence: [{ key: "1-self-1", ...assessment, priority: "optional" }],
  };
  assert.equal(
    recordProblem(".", { reviews: [record] })?.reason,
    "review-inconsistent",
  );
});
