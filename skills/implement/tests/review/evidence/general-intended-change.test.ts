import { assessment, finding, missing } from "../_evidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("a general requirement changing the return value takes precedence over an old passing proof", () => {
  const item = { ...finding, quote: "read => 1" };
  const check = {
    ...missing.self.treatments[0],
    base: { verdict: "passes" as const, output: "ok" },
  };
  const result = assessment(
    item,
    check,
    {
      priority: "optional",
      question: "",
      verification: "The general rule supersedes the former return value",
    },
    [item.quote],
  );
  assert.notEqual(result.priority, "required");
});
