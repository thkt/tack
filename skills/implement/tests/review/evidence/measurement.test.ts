import {
  required,
  assess,
  failed,
  assessment,
  finding,
  optional,
} from "../fixtures/evidence.ts";
import { runProof } from "../../../scripts/proof.ts";
import {
  commitFile,
  fixture,
  useLaunchFixture,
} from "../../fixtures/launcher.ts";
import assert from "node:assert/strict";
import test from "node:test";

useLaunchFixture();

test("a failure alone cannot turn an invalid or incomplete review into an obligation", () => {
  assert.equal(assess().priority, "pending");
  assert.equal(assess({}, failed, failed, required).priority, "required");
  assert.throws(
    () =>
      assess({}, failed, failed, {
        ...required,
        judgment: "required" as never,
      }),
    /invalid judgment/,
  );
  assert.throws(
    () =>
      assess({}, failed, failed, {
        ...required,
        missing: ["observed difference"],
      }),
    /unsupported obligation: missing evidence/,
  );
});

test("agreement evidence must cite a complete supplied line, even without a runnable proof", () => {
  const line = "guide.txt に「Keep locks」を追記する。";
  const item = {
    ...finding,
    proof: { kind: "none", path: "", content: "", rule: "" },
  };
  const cite = (quote: string) =>
    assessment(
      item,
      { treatment: "quoted", quote_valid: true, current: null, base: null },
      { ...required, quote },
      [line],
    );
  const result = cite(line);
  assert.equal(result.priority, "required");
  assert.equal(result.specification, line);
  assert.deepEqual(
    result.confirmed.map((v) => v.quote),
    [line],
  );
  assert.throws(
    () => cite("Keep locks"),
    /quote must match a full citable line/,
  );
  assert.throws(() => cite(""), /missing agreement quote/);
});

test("an agreed finding can stand without a runnable base, a regression needs a passing base", () => {
  const base = {
    verdict: "unrunnable" as const,
    reason: "not-bun" as const,
    output: "",
  };
  const passing = { verdict: "passes" as const, output: "ok" };
  const regression = { ...required, judgment: "regression" as const };
  assert.equal(assess({}, failed, base, required).priority, "required");
  assert.equal(assess({}, failed, passing, regression).priority, "required");
  assert.throws(
    () => assess({}, failed, passing, optional),
    /measured regression/,
  );
  const unresolved = assess({}, failed, passing, {
    missing: ["observed difference"],
  });
  assert.equal(unresolved.priority, "pending");
  assert.deepEqual(unresolved.missing, ["observed difference"]);
  for (const prior of [failed, base])
    assert.throws(
      () => assess({}, failed, prior, regression),
      /regression needs base passing/,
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
  assert.equal(
    current.failures?.[0].column,
    proof.content.lastIndexOf("toBe") + 1,
  );
  assert.equal(current.failures?.[0].line, 1);
});
