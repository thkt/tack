import {
  required,
  assessment as assessReport,
  assess,
  failed,
  finding,
} from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("a measured violation of an explicit abnormal input survives an unavailable base", () => {
  const proof = { ...finding.proof, content: "expect(read(-1)).toBe(2)" };
  const priority = (quote: string, explicit = true) =>
    assess(
      { condition: "read(-1)", quote, proof },
      failed,
      { verdict: "unrunnable", reason: "not-bun", output: "" },
      explicit ? required : {},
    ).priority;
  assert.equal(priority("read(-1) は 2 を返す。"), "required");
  assert.equal(priority("read(-1) returns 2."), "required");
  assert.equal(priority("read(-1) は 2 を返さない。", false), "pending");
});

test("a required literal missing from a text document is a violation", () => {
  const item = {
    evidence: {
      ...finding.evidence,
      occurrence: "guide.txt",
      expected: "Keep locks",
    },
    proof: { kind: "none", path: "", content: "", rule: "" },
  };
  const priority = (quote: string, explicit = true) =>
    assessReport(
      { ...finding, ...item, quote },
      { treatment: "quoted", quote_valid: true, current: null, base: null },
      explicit ? required : {},
    ).priority;
  assert.equal(priority("guide.txt に「Keep locks」を追記する。"), "required");
  assert.equal(priority("Add `Keep locks` to guide.txt."), "required");
  assert.equal(
    priority("Do not add `Keep locks` to guide.txt.", false),
    "pending",
  );
});
