import test from "node:test";
import assert from "node:assert/strict";
import { assess, finding, failedExpectation } from "../_evidence.ts";
test("an alias for a different export cannot establish the agreed read behavior", () => {
  const content =
    'import { other as read } from "./queue"; test("x", () => expect(read(null)).toBe(2));';
  const current = failedExpectation(content);
  const result = assess(
    { quote: "read(null) => 2", proof: { ...finding.proof, content } },
    current,
    current,
    {
      valid: false,
      verification: "The import binds other",
    },
  );
  assert.notEqual(result.priority, "required");
});
