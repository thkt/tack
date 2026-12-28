import { assessment as assessReport, finding, missing } from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("an unrelated measurement cannot prove that a required document literal is missing", () => {
  for (const occurrence of ["package.json", "bun.lock"]) {
    const item = {
      ...finding,
      quote: occurrence + " must contain 2",
      evidence: { ...finding.evidence, occurrence },
    };
    const result = assessReport(item, missing.self.treatments[0]);
    assert.notEqual(result.priority, "required");
    assert.ok(result.missing.includes("observed difference"));
  }
});
