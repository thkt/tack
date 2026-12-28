import {
  assessment as assessReport,
  application,
  finding,
  waived,
} from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

for (const id of ["read", "check"])
  test("the same syntax evidence can inherit a waiver for " + id, () => {
    const item = {
      ...finding,
      proof: {
        kind: "ast-grep",
        path: "",
        content: "",
        rule:
          "id: " + id + "\nlanguage: TypeScript\nrule:\n  pattern: read(null)",
      },
    };
    const assess = (file: string) => {
      const current = {
        verdict: "fails" as const,
        output: "match",
        matches: [{ file, line: 1, end_line: 1, text: "read(null)" }],
      };
      return assessReport(item, {
        treatment: "quoted",
        quote_valid: true,
        current,
        base: current,
      });
    };
    const assessment = assess("queue.ts");
    assert.equal(assessment.priority, "pending");
    assert.deepEqual(
      application(
        waived(assessment),
        assessment,
        true,
        "unchanged trigger and impact",
      ).inherited,
      { round: 1, key: "1-self-1" },
    );
    assert.equal(
      application(
        waived(assessment),
        assess("other.ts"),
        false,
        "different target or new observation",
      ).inherited,
      undefined,
    );
  });
