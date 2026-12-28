import {
  required,
  optional,
  assessment as assessReport,
  finding,
  missing,
} from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("a defensive label cannot hide another explicit requirement in the agreement", () => {
  const item = {
    ...finding,
    quote: "read => 2",
    evidence: { ...finding.evidence, occurrence: "hypothesis" },
  };
  const check = (line: string, explicit = true) =>
    assessReport(
      item,
      missing.self.treatments[0],
      explicit ? { ...required, quote: line } : optional,
      [item.quote, line],
    );
  for (const line of ["read(null) => 2", "read(null) は 2 を返す。"]) {
    const result = check(line);
    assert.equal(result.priority, "required");
    assert.deepEqual(
      result.confirmed.map((vote) => vote.quote),
      [line, line],
    );
  }
  assert.equal(check("read(0) => 2", false).priority, "optional");
});

test("a past observation alone is not a requirement for the input", () => {
  const item = { ...finding, quote: "read(null) returned 2" };
  const result = assessReport(item, missing.self.treatments[0]);
  assert.equal(result.priority, "pending");
});
