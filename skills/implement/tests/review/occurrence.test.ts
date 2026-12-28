import {
  required,
  assessment as assessReport,
  failed,
  finding,
} from "./_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  commitFile,
  fixture,
  useLaunchFixture,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

test("a fenced example, dead code and an unrelated table do not establish an execution path or a contract", () => {
  const { repo } = fixture();
  const sources = {
    "notes.md": "Unreachable example only\n```ts\nread(-1);\n```",
    "dead.ts": "if (false) {\nread(-1);\n}",
    "other.txt": "read(-1) => 2",
  };
  for (const [occurrence, content] of Object.entries(sources)) {
    commitFile(repo, occurrence, content);
    const item = {
      ...finding,
      quote: "read => 2",
      condition: "read(-1)",
      evidence: { ...finding.evidence, occurrence },
      proof: { ...finding.proof, content: "expect(read(-1)).toBe(2)" },
    };
    const result = assessReport(item, {
      treatment: "quoted",
      quote_valid: true,
      current: failed,
      base: failed,
    });
    assert.equal(result.priority, "pending", occurrence);
  }
});

test("the designated function and version determine whether the source supports this input", () => {
  const { repo } = fixture();
  const occurrence = "calls.tsv";
  const item = {
    ...finding,
    quote: "read => 2",
    evidence: { ...finding.evidence, occurrence },
  };
  const assess = (designation: string, confirmed = false) =>
    assessReport(
      item,
      { treatment: "quoted", quote_valid: true, current: failed, base: failed },
      confirmed ? required : {},
      [designation + ": " + occurrence],
    ).priority;
  commitFile(repo, occurrence, "read(null) => 2");
  commitFile(repo, occurrence, "read(null)\t0");
  assert.equal(assess("read contract", true), "required");
  assert.equal(assess("read observations"), "pending");
  commitFile(repo, occurrence, "read(null)\t5");
  assert.equal(assess("read contract"), "pending");
  assert.equal(assess("write observations"), "pending");
  assert.equal(assess("read observations", true), "required");
});
