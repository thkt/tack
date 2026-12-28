import {
  required,
  assessment as assessReport,
  assess,
  failed,
  finding,
} from "../_evidence.ts";
import { runProof } from "../../../scripts/proof.ts";
import {
  commitFile,
  fixture,
  useLaunchFixture,
} from "../../fixtures/_launch-fixture.ts";
import assert from "node:assert/strict";
import test from "node:test";

useLaunchFixture();

test("another assertion failing does not measure the cited condition", () => {
  const proof = {
    ...finding.proof,
    content:
      'test("queue", () => { expect(read(0)).toBe(2); expect(read(1)).toBe(2); });',
  };
  const input = { condition: "read(0)", quote: "read(0) => 2", proof };
  const failure = {
    ...failed,
    output: "expect(read(1)).toBe(2)\n" + failed.output,
  };
  assert.equal(assess(input, failure, failure).priority, "pending");
  assert.equal(
    assess(input, failure, { verdict: "passes", output: "" }).priority,
    "pending",
  );
});

test("only the failing assertion on the same source line supplies a measurement", async () => {
  const { repo } = fixture();
  commitFile(repo, "package.json", '{"packageManager":"bun@1.4.5"}');
  commitFile(repo, "queue.ts", "export const read = (n: number) => 2-n;");
  const proof = {
    kind: "test" as const,
    path: "queue.test.ts",
    rule: "",
    content:
      'import { test, expect } from "bun:test"; import { read } from "./queue"; test("two", () => { expect(read(0)).toBe(2); expect(read(1)).toBe(2); });',
  };
  const current = await runProof(repo, "HEAD", proof);
  assert.equal(current.verdict, "fails");
  if (current.verdict !== "fails") throw Error("expected failure");
  assert.equal(
    current.failures?.[0].column,
    proof.content.lastIndexOf("toBe") + 1,
  );
  assert.ok(current.coverage?.includes("SF:queue.ts"));
  const check = (condition: string, matches: boolean) =>
    assessReport(
      { ...finding, condition, proof, quote: condition + " => 2" },
      { treatment: "quoted", quote_valid: true, current, base: current },
      matches ? required : { valid: false },
    );
  assert.equal(check("read(0)", false).priority, "pending");
  assert.equal(check("read(1)", true).priority, "required");
});
