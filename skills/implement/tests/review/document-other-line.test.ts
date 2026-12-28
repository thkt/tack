import { required, assessment as assessReport, finding } from "./_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  fixture,
  useLaunchFixture,
  commitFile,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();
test("a required missing document is checked against the entire agreement", () => {
  const { repo } = fixture();
  const item = {
    ...finding,
    quote: "Document setup",
    proof: { kind: "none", path: "", content: "", rule: "" },
    evidence: {
      ...finding.evidence,
      occurrence: "missing-doc.md",
      expected: "Setup",
      observed: "missing",
    },
  };
  const check = (line: string, absent = false) =>
    assessReport(
      item,
      { treatment: "quoted", quote_valid: true, current: null, base: null },
      absent ? { ...required, quote: line } : {},
      [item.quote, line],
    );
  const rule = "missing-doc.md must contain Setup";
  assert.equal(check(rule, true).priority, "required");
  assert.equal(check(rule, true).specification, rule);
  assert.equal(check("other.md must contain Setup").priority, "pending");
  commitFile(repo, "missing-doc.md", "Setup");
  assert.notEqual(check(rule).priority, "required");
});
