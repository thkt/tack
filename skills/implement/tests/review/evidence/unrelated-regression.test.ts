import assert from "node:assert/strict";
import test from "node:test";
import { assess, failed, finding } from "../_evidence.ts";

for (const [quote, content] of [
  ["read(null) => 2", 'test("queue",()=>expect(read(1)).toBe(2))'],
  [finding.quote, "expect(lockOwner()).toBe(2)"],
  [finding.quote, "throw Error()"],
])
  test("a different regression cannot prove read(null) via " + content, () => {
    const result = assess(
      { quote, proof: { ...finding.proof, content } },
      failed,
      { verdict: "passes", output: "ok" },
    );
    assert.equal(result.priority, "pending");
    assert.ok(result.missing.includes("observed difference"));
  });
