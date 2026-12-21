import test from "node:test";
import assert from "node:assert/strict";
import { assess, finding, failed } from "./_evidence.ts";
test("an alias for a different export cannot establish the agreed read behavior", () => {
  const content =
    'import { other as read } from "./queue"; test("x", () => expect(read(null)).toBe(2));';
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
      verification: "The import binds other",
    },
  );
  assert.notEqual(result.priority, "required");
});
