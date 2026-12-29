import assert from "node:assert/strict";
import test from "node:test";
import { assess, finding } from "../fixtures/evidence.ts";

test("an earlier failure cannot establish an assertion that never ran", () => {
  for (const first of ["expect(1).toBe(2)", "expect(read(1)).toBe(2)"]) {
    const proof = {
      ...finding.proof,
      content: first + "; " + finding.proof.content,
    };
    assert.equal(
      assess({ quote: "read(null) => 2", proof }).priority,
      "pending",
    );
  }
});
