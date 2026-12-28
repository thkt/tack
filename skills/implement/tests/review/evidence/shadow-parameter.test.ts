import test from "node:test";
import assert from "node:assert/strict";
import { finding, failedExpectation, assess } from "../_evidence.ts";
test("a function parameter shadowing a real import cannot establish an implementation measurement", () => {
  const content =
    'import { read } from "./queue"; test("mock",()=>{ ((read)=>expect(read(null)).toBe(2))(()=>1); });';
  const current = failedExpectation(content);
  const result = assess(
    { quote: "read(null) => 2", proof: { ...finding.proof, content } },
    current,
    current,
    {
      valid: false,
      verification: "The parameter binds a mock",
    },
  );
  assert.notEqual(result.priority, "required");
});
