import test from "node:test";
import assert from "node:assert/strict";
import { assessment, finding, required } from "../fixtures/evidence.ts";
import { emptyProof } from "../fixtures/answers.ts";
for (const method of ["measurement", "execution-path"] as const)
  test("a regression can be verified by " + method, () => {
    const item = { ...finding, quote: "", proof: emptyProof };
    const check = {
      treatment: "unproven" as const,
      quote_valid: false,
      current: null,
      base: null,
    };
    const choice = {
      ...required,
      judgment: "regression" as const,
      comparison: {
        method,
        base: "queue.ts:1 returns 2",
        current: "queue.ts:1 returns 1",
      },
    };
    assert.equal(assessment(item, check, choice).priority, "required");
    assert.throws(
      () =>
        assessment(item, check, {
          ...choice,
          comparison: { ...choice.comparison, base: "" },
        }),
      /missing base result/,
    );
  });
