import { application, assess, finding, waived } from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("an identical toEqual counterexample inherits a human waiver", () => {
  for (const matcher of ["toEqual", "toStrictEqual"]) {
    const result = assess({
      proof: {
        ...finding.proof,
        content: "expect(read(null))." + matcher + "(2)",
      },
    });
    assert.deepEqual(
      application(waived(result), result, true, "unchanged trigger and impact")
        .inherited,
      { round: 1, key: "1-self-1" },
    );
  }
});
