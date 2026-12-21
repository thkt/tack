import test from "node:test";
import assert from "node:assert/strict";
import { finding, failed, assess } from "./_evidence.ts";
test("a function parameter shadowing a real import cannot establish an implementation measurement", () => {
  const content =
    'import { read } from "./queue"; test("mock",()=>{ ((read)=>expect(read(null)).toBe(2))(()=>1); });';
  const current = {
    ...failed,
    failures: [
      {
        line: 1,
        column: content.indexOf("toBe") + 1,
        message: "expect(received).toBe(expected)\n\n" + failed.output,
      },
    ],
  };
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
