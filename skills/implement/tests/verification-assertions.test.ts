/// <reference types="node" />
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import { rangesOf } from "../scripts/correction-sites.ts";
import { deferredInventory, verify } from "../scripts/verification.ts";
import { editId, assertStopped, assertSucceeded, IMPLEMENTED, ISSUE_REPLY, launchRecord, useLaunchFixture } from "./_launch-fixture.ts";
import { assessments, verificationRetryWorktree, setup, verified, finding, draft, comparison, limitSource, numbersPath } from "./_verification.ts";

useLaunchFixture();

for (const mode of ["first failure", "failing expect", "assert both", "assert one", "assert kept", "assert strict both", "assert strict one", "assert property", "assert require", "assert callable", "throw expect", "throw assert", "loop table", "each table"]) {
  test("correction execution evidence " + mode, async () => {
    const worktree = verificationRetryWorktree({
      "value.ts": 'export const allowed = (n:number) => n < 10; export const parse=(s:string)=>{if(!s)throw Error("empty");return Number(s)};',
    });
    const header = 'import {test,expect} from "bun:test"; import {allowed} from "./value";\n';
    const shared = mode.startsWith("assert") || mode === "failing expect";
    const throwing = mode.startsWith("throw");
    const before = mode === "throw assert" ? 'assert.throws(()=>parse(""))' : 'expect(parse("1")).toBe(2)';
    const after = mode === "throw assert" ? 'assert.equal(parse(""),0)' : 'expect(parse("")).toBe(0)';
    const imports = mode.startsWith("assert strict") ? 'import {strict as assert} from "node:assert";' :
      mode === "assert property" ? 'import assert from "node:assert";' :
      mode === "assert require" || mode === "assert callable" ? 'const assert=require("node:assert");' : 'import assert from "node:assert/strict";';
    const checkBody = mode === "assert kept" ? `expect.assertions(1); expect(n).toBe(n); assert.ok(threshold > 0);
  strict.ok(n); plain.strict.ok(n); require("node:assert").ok(n); require("node:assert")(n);
  mkdirSync(".git/once-" + n);` : mode === "assert property" ? "assert.strict.ok(n);" : mode === "assert callable" ? "assert(n);" :
      mode === "failing expect" ? "expect(threshold).toBeGreaterThan(1);" : "assert.ok(threshold > 0);";
    const original = header + (throwing ? `${imports} import {parse} from "./value"; test("limit",()=>{${before};});` :
      shared ? `${imports}
${mode === "assert kept" ? 'import plain, {strict} from "node:assert"; import {mkdirSync} from "node:fs";' : ""}
const threshold = 1;
for (const n of [1,2]) test("item "+n,()=>{
  if (threshold === 3 && n === 2) return;
  ${checkBody}
});` : mode === "each table" ? 'test.each([[9,true],[10,false]])("limit %i",(n,want)=>expect(allowed(n)).toBe(want));' :
      mode === "loop table" ? 'for (const [n,want] of [[9,true],[10,false]] as const) test("limit "+n,()=>expect(allowed(n)).toBe(want));' :
      'test("limit",()=>{expect(allowed(10)).toBe(false); expect(allowed(9)).toBe(true);});');
    const fragment = throwing ? before : shared ? "const threshold = 1;" : mode === "loop table" ? "[10,false]" :
      mode === "each table" ? "false" : "expect(allowed(10)).toBe(false)";
    const corrected = throwing ? original.replace(before, after) : shared ? original.replace("= 1;", mode === "assert kept" ? "= 2;" : "= 3;") : original.replace("false", "true");
    const names = shared ? mode.endsWith(" one") ? ["item 1"] : ["item 1", "item 2"] : [throwing || mode === "first failure" ? "limit" : "limit 10"];
    const targets = names.map(name => ({ path: numbersPath, name, id: editId(numbersPath, original, fragment) }));
    const blocked = shared && mode !== "assert kept";
    let turn = 0;
    const result = await verify(preparedAt(worktree)!, ISSUE_REPLY.body, async (dir, prompt) => {
      if (++turn === 1) {
        writeFileSync(join(dir, numbersPath), original);
        return verified;
      }
      if (turn === 2) return comparison("c", { ...finding("test", mode, [numbersPath]), targets }).reply;
      if (turn === 4) return { session_id: "again", result: JSON.stringify({ reason: "checked", assessments: assessments(), findings: [],
        ...(!shared && { expectedFailures: { [numbersPath]: throwing ? "base throws on empty input before assertion" : "base excludes ten" } }) }) };
      const check = JSON.parse(prompt.split("\n").at(-1)!).check;
      const preflight = (text: string) => {
        writeFileSync(join(dir, numbersPath), text);
        return spawnSync("bun", [check], { cwd: dir, encoding: "utf8" });
      };
      if (mode.endsWith("table")) {
        const neighbor = preflight(corrected.replace("[9,true]", "[9,false]"));
        assert.match(neighbor.stdout, /Invalid correction scope/);
      }
      const checked = preflight(corrected);
      assert.equal(checked.status, blocked ? 1 : 0, checked.stdout);
      if (blocked) assert.match(checked.stdout, /item 2/);
      if (mode === "assert kept") assert.match(checked.stdout, /"assertions":"1".*"nodeAssertions":5/);
      return draft("v2", "corrected");
    });
    if (blocked) assert.match(String(result?.detail), /item 2/);
    else assert.equal(result, null);
    assert.equal(turn, blocked ? 3 : 4);
    if (throwing) {
      const { history } = launchRecord(worktree).verification as { history: unknown };
      const joined = (count: number) => deferredInventory(history, [{ path: numbersPath, cases: [
        { name: "limit", skipped: false, failed: false, assertions: mode === "throw expect" ? String(count) : "0", nodeAssertions: mode === "throw assert" ? count : 0 },
      ] }]);
      assert.match(String(joined(0).issue), /Missing replacement/);
      assert.equal(joined(1).issue, undefined);
    }
  });
}

test("a dynamic suite ends at its own argument and template prefixes bind the correct case", () => {
  const original = 'for (const s of ["x"]) describe("s" + s, () => { test("b", () => { expect(1).toBe(2); }); test(`a ${s}`, () => expect(2).toBe(2)); });';
  const first = { path: numbersPath, suite: "sx", name: "b", id: editId(numbersPath, original, "expect(1).toBe(2)") };
  const second = { ...first, name: "a x", id: editId(numbersPath, original, "expect(2).toBe(2)") };
  assert.ok(Array.isArray(rangesOf(numbersPath, original, [first, second])));
  assert.match(JSON.stringify(rangesOf(numbersPath, original, [{ ...second, name: "b x" }])), /case or operation mismatch/);
});

for (const mode of ["runs", "returns", "unexplained"]) {
  test("argument exception requires evidence and a joined assertion " + mode, () => {
    const path = "parse.test.ts";
    const fragment = 'assert.throws(()=>parse(""))';
    const original = `import {test} from "bun:test"; import assert from "node:assert/strict"; import {allowed} from "./value";
const parse = (s:string) => { if (!s && !allowed(10)) throw Error("empty"); return Number(s); };
test("empty",()=>{ if (allowed(11)) return; ${fragment}; });`;
    const corrected = original.replace(fragment, 'assert.equal(parse(""),0)');
    const target = { path, name: "empty", id: editId(path, original, fragment) };
    const { start, roles } = setup({
      verify: [{ files: { [path]: original }, reply: verified }, { files: { [path]: corrected }, reply: draft("v2", "empty") }],
      compare: [comparison("c", { ...finding("test", "empty", [path]), targets: [target] }),
        { reply: { session_id: "c2", result: JSON.stringify({ reason: "empty", assessments: assessments(), findings: [],
          ...(mode !== "unexplained" && { expectedFailures: { [path]: "base throws on empty input before equal" } }) }) } }],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": mode === "returns" ? limitSource.replace("10", "11") : limitSource } }],
    }, true);
    const result = start();
    if (mode === "runs") assertSucceeded(result);
    else {
      const problem = assertStopped(result, "verification-technical");
      assert.match(String(problem.detail), mode === "returns" ? /Missing replacement.*empty/s : /Unexplained exit/);
      assert.ok(!roles().includes("self"));
    }
  });
}

const limitPath = "limit.test.ts";
const ordinaryLimit = 'import {describe,test,expect} from "bun:test"; import * as value from "./value";\ntest("ordinary",()=>expect(value.allowed(9)).toBe(true));\n';
const limitSuite = 'describe("new API",()=>{const limit=value.limit();test("limit",()=>expect(limit).toBe(10));});';
const limitCoverage = comparison("c", finding("coverage", "limit", [limitPath]));

for (const mode of ["failing", "passing", "only suite", "missing evidence", "skip", "unrelated", "lost"]) {
  test("partial correction on the base: " + mode, () => {
    const guard = mode === "lost" ? 'if (!process.env.HIDE) ' : "";
    const addition = mode === "only suite" ? "" : guard + 'test("eleven",()=>expect(value.allowed(' + (mode === "passing" || mode === "lost" ? 8 : 10) + ')).toBe(true));\n';
    const suite = mode === "unrelated" ? 'describe("setup",()=>{if (!value.limit) throw Error("broken fixture");});' + limitSuite :
      mode === "skip" ? limitSuite.replace("test(", "test.skip(") : limitSuite;
    const { start, resume, worktree, roles, f } = setup({
      verify: [
        { files: { [limitPath]: ordinaryLimit }, reply: verified },
        { files: { [limitPath]: ordinaryLimit + addition + suite }, reply: draft("v2", "limit") },
      ],
      compare: [limitCoverage, { reply: { session_id: "c2", result: JSON.stringify({
        reason: "base lacks limit", assessments: assessments(), findings: [], expectedFailure: "boundary fails",
        expectedFailures: mode === "missing evidence" ? {} : { [limitPath]: "value.ts lacks the agreed limit function" },
      }) } }],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": "export const allowed=(n:number)=>n<=10; export const limit=()=>10;" } }],
    }, true, "Allow ten and add a limit function returning 10 to value.ts.");
    assertStopped(start(), "verification-technical");
    if (mode === "lost") {
      const bun = join(f.bin, "bun");
      writeFileSync(bun, readFileSync(bun, "utf8").replace("exec ", "export HIDE=1\nexec "));
    }
    const result = resume();
    const rejection: Record<string, RegExp> = {
      unrelated: /broken fixture/,
      lost: /Missing, duplicate or unexecuted original cases/,
      skip: /Unexecuted addition/,
      "missing evidence": /recheck is exhausted/,
    };
    if (rejection[mode]) {
      const stop = assertStopped(result, "verification-technical");
      assert.match(String(stop.detail), rejection[mode]);
      assert.ok(!roles().includes("self"));
      return;
    }
    assertSucceeded(result);
    const record = launchRecord(worktree);
    const { execution } = (record.verification as { history: { execution: { files: { verified: boolean; cases: { name: string }[] }[] } } }).history;
    assert.equal(execution.files[0].verified, false);
    const names = addition ? ["eleven", "ordinary"] : ["ordinary"];
    assert.deepEqual(execution.files[0].cases.map(c => c.name).sort(), names);
    const integration = record.integration as { files: { path: string; cases: { name: string }[] }[] };
    assert.deepEqual(integration.files.find(f => f.path === limitPath)?.cases.map(c => c.name).sort(), [...names, "limit"].sort());
    assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  });
}

test("partial correction on the base: self-check defers missing API execution", async () => {
  const worktree = verificationRetryWorktree({ "value.ts": "export const allowed=(n:number)=>n<10;" });
  let turn = 0;
  await verify(preparedAt(worktree)!, ISSUE_REPLY.body, async (dir, prompt) => {
    if (++turn === 1) {
      writeFileSync(join(dir, limitPath), ordinaryLimit);
      return verified;
    }
    if (turn === 2) return limitCoverage.reply;
    writeFileSync(join(dir, limitPath), ordinaryLimit + limitSuite);
    const check = spawnSync("bun", [JSON.parse(prompt.split("\n").at(-1)!).check], { cwd: dir, encoding: "utf8" });
    assert.equal(check.status, 2);
    assert.match(check.stdout, /"name":"ordinary"/);
    return draft("v2", "limit");
  });
  assert.equal(turn, 3);
});
