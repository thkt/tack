import test from "node:test";
import assert from "node:assert/strict";
import { finding } from "../../fixtures/evidence.ts";
import { targetOf } from "../../../../scripts/review/decisions.ts";
import { recheckOf } from "../../../../scripts/review/rechecks.ts";
test("a specification supplied during assessment preserves the checked match scope", async () => {
  const a = { file: "a.ts", line: 1, end_line: 1, text: "read(null)" },
    b = { ...a, file: "other.ts" };
  const both = { verdict: "fails" as const, matches: [a, b], output: "" };
  const item = {
    ...finding,
    quote: "",
    proof: {
      kind: "ast-grep",
      path: "",
      content: "",
      rule: "id: read\nlanguage: TypeScript\nrule:\n  pattern: read(null)",
    },
  };
  const check = {
    current: both,
    base: both,
    quote_valid: false,
    treatment: "in-scope" as const,
    in_scope: [a],
    out_of_scope: [b],
  };
  const assess = (specification: string) =>
    targetOf("1-self-1", "self", item, check, {
      priority: "required",
      specification,
    });
  const rerun = (specification: string) =>
    recheckOf(assess(specification), { ...both, matches: [b] }, async () => ({
      scope: new Map(),
    }));
  assert.equal((await rerun("")).state, "fixed");
  assert.equal((await rerun("Prevent wrong reads")).state, "fixed");
});
