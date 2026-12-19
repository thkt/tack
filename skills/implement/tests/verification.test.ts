/// <reference types="node" />
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import { junitReport } from "../scripts/proof.ts";
import { rangesOf } from "../scripts/correction-sites.ts";
import { deferredInventory, verify, joinTests } from "../scripts/verification.ts";
import { investigationMarker } from "../../_lib/issue.ts";
import { editId, REJECTED, REPAIRED, judging, allStates, type Turn, sampleTest, assertStopped, assertSucceeded, CLEAN_REVIEWS, commitToBase, fakeGh, fakeRounds, fixture, git, IMPLEMENTED, interceptGit, ISSUE_REPLY, launchRecord, rewriteLaunch, roundCalls, run, SCOPE_LINE, type Script, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";

useLaunchFixture();

const setup = (script: Script, check = false, body = ISSUE_REPLY.body, baseFiles?: Record<string,string>) => {
  const f = fixture();
  const { title } = ISSUE_REPLY;
  fakeGh(f, { ...ISSUE_REPLY, body, comments: [{ body: investigationMarker(title, body) + "\nwrong hypothesis" }] });
  if (check) writeFileSync(join(f.bin, "bun"), `#!/bin/sh
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`, { mode: 0o755 });
  if (check) commitToBase(f, {
    "package.json": JSON.stringify({ name: "example", scripts: { "check:feedback": "bun test" } }),
    "bun.lock": '{"lockfileVersion":1,"workspaces":{"":{"name":"example"}},"packages":{}}',
    "value.ts": "export const allowed = (n:number) => n < 10;",
    "implementation.test.ts": 'import {test,expect} from "bun:test"; import {allowed} from "./value"; test("below",()=>expect(allowed(9)).toBe(true));',
  });
  if (baseFiles) commitToBase(f, baseFiles);
  fakeRounds(f, { ...CLEAN_REVIEWS, implement: [IMPLEMENTED], ...script });
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  const worktree = worktreeOf(f);
  const start = (env = {}) => run(f, (plan.next as { args: string[] }).args, env);
  const resume = () => run(f, ["resume", worktree]);
  const roles = () => roundCalls(f).map(call => call.role);
  const read = (name: string) => readFileSync(join(worktree, name), "utf8");
  return { f, plan, worktree, start, resume, roles, read };
};

const verified = { session_id: "v", result: JSON.stringify({ expected: "allow ten", findings: [] }) };

test("verification compares concrete tests without hypotheses and survives implementation failure", () => {
  const { f, plan, worktree, start, resume, roles, read } = setup({ implement: [{ exit: 1, change: true }, IMPLEMENTED] });
  assertStopped(start(), "child-failed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  const prompt = (role: string) => readFileSync(join(f.logs, role + "-0-stdin"), "utf8");
  assert.deepEqual(JSON.parse(prompt("verify").split("\n").at(-1)!), plan.verification);
  const comparison = JSON.parse(prompt("compare").split("\n").at(-1)!);
  assert.equal(comparison.body, ISSUE_REPLY.body);
  assert.equal(comparison.expected, "observable outcome");
  assert.match(comparison.patch, /verify 0/);
  assert.doesNotMatch(prompt("compare"), /wrong hypothesis/);
  assert.match(prompt("implement"), /wrong hypothesis/);
  assertSucceeded(resume());
  assert.match(String((launchRecord(worktree).test_comparison as { skipped: string }).skipped), /No separate changed tests/);
  assert.equal(read("result.test.ts"), sampleTest("verify 0"));
  assert.equal(git(worktree, "status", "--porcelain"), "");
  const calls = roles().slice(0, 4);
  assert.equal(calls.filter(role => role === "implement").length, 2);
  assert.equal(calls.at(-1), "implement");
  assert.deepEqual(calls.filter(role => role !== "implement"), ["verify", "compare"]);
  assert.deepEqual(roles().slice(4).sort(), ["independent", "self"]);
});

test("verification failure can retry from base and malformed comparison blocks review", () => {
  const { start, resume, roles } = setup({ verify: [{ exit: 1, acceptance: true }, { acceptance: true, reply: verified }], compare: [{ reply: { session_id: "other", result: "CONFLICT boundary" } }] });
  assertStopped(start(), "verification-failed");
  assertStopped(resume(), "verification-failed");
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "verify", "compare"]);
});

test("verification conflict preserves both edits without partial application", () => {
  const { start, resume, worktree, read, roles } = setup({ implement: [{ ...IMPLEMENTED, files: { "result.test.ts": sampleTest("implement 0") } }] });
  assertStopped(start(), "test-conflict");
  assert.equal(read("result.test.ts"), sampleTest("implement 0"));
  const record = launchRecord(worktree).verification as { dir: string };
  assert.equal(readFileSync(join(record.dir, "result.test.ts"), "utf8"), sampleTest("verify 0"));
  writeFileSync(join(worktree, "branch.test.ts"), read("result.test.ts"));
  writeFileSync(join(worktree, "result.test.ts"), sampleTest("verify 0"));
  assertSucceeded(resume());
  assert.equal(read("result.test.ts"), sampleTest("verify 0"));
  const calls = roles().slice(0, 3);
  assert.equal(calls.filter(role => role === "implement").length, 1);
  assert.deepEqual(calls.filter(role => role !== "implement"), ["verify", "compare"]);
  assert.deepEqual(roles().slice(3).sort(), ["independent", "self"]);
});

test("verification rejects Issue drift after implementation without committing either side", () => {
  const issue = { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" };
  const { f, start, resume, worktree, read, roles } = setup({ implement: [{ ...IMPLEMENTED, issue }] });
  assertStopped(start(), "requirements-changed");
  assertStopped(resume(), "requirements-changed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  assert.equal(git(worktree, "rev-parse", "HEAD"), launchRecord(worktree).base);
  const calls = roles();
  assert.equal(calls.filter(role => role === "implement").length, 1);
  assert.deepEqual(calls.filter(role => role !== "implement"), ["verify", "compare"]);
  fakeRounds(f, {
    verify: [{}, { files: { "result.spec.ts": sampleTest("verify 1") }, reply: verified }],
    compare: [{}, { reply: { session_id: "comparison", result: JSON.stringify({ reason: "covered", findings: [] }) } }],
    implement: [{}, IMPLEMENTED], reread: [IMPLEMENTED], ...CLEAN_REVIEWS,
  });
  const revised = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  assertSucceeded(run(f, (revised.next as { args: string[] }).args));
  assert.equal(read("result.spec.ts"), sampleTest("verify 1"));
  assert.equal((launchRecord(worktree).verification as { issue_digest: string }).issue_digest, revised.issue_digest);
});

test("verification catches a missed boundary before either review, then checks the integrated fix", () => {
  const { start, worktree, roles, f } = setup({ verify: [{ acceptance: true, reply: verified }], continue: [{ exit: 1 }] }, true);
  assertStopped(start(), "child-failed");
  const testAt = (file: string) => spawnSync(process.execPath, ["test", file], { cwd: worktree }).status;
  assert.equal(testAt("implementation.test.ts"), 0);
  assert.equal(testAt("acceptance.test.ts"), 1);
  const calls = roles();
  assert.equal(calls.filter(role => role === "implement").length, 1);
  assert.equal(calls.at(-1), "continue");
  assert.deepEqual(calls.filter(role => role !== "implement"), ["verify", "compare", "continue"]);
  writeFileSync(join(worktree, "value.ts"), "export const allowed = (n:number) => n <= 10;");
  fakeRounds(f, { continue: [{}, IMPLEMENTED], ...CLEAN_REVIEWS });
  assertSucceeded(run(f, ["resume", worktree]));
  assert.deepEqual((launchRecord(worktree).checks as { outcome: string }[]).map(row => row.outcome), ["passed"]);
  assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  writeFileSync(join(worktree, "package.json"), "{}");
  git(worktree, "commit", "-am", "remove check", "--amend");
  assertStopped(run(f, ["resume", worktree, "--recover", "review"]), "check-unverified");
  assert.equal(roles().length, 7);
});

test("mixed verification preserves the reviewed test and reports excluded files before integration", () => {
  const files = { "accepted.test.ts": sampleTest("test"), "product.ts": "wrong", "README.md": "wrong" };
  const { start, worktree, read, roles, f } = setup({
    verify: [{ files, reply: verified }, { files: { "accepted.test.ts": "clean" }, reply: verified }],
    compare: [0, 1].map(() => ({ reply: { session_id: "other", result: JSON.stringify({ reason: "covered", findings: [] }) } })),
    implement: [{ ...IMPLEMENTED, files: { "implementation.ts": "kept" } }],
  });
  const stopped = assertStopped(start(), "verification-non-test", "resume");
  for (const path of ["product.ts", "README.md"]) assert.ok(String(stopped.detail).includes(path));
  assert.doesNotMatch(readFileSync(join(f.logs, "compare-0-stdin"), "utf8").replace(SCOPE_LINE, ""), /product.ts|README.md/);
  const instruction = readFileSync(join(f.logs, "implement-0-stdin"), "utf8");
  assert.ok(instruction.includes(SCOPE_LINE));
  assert.equal(read("implementation.ts"), "kept");
  assert.equal(read("README.md"), "readme\n");
  for (const path of ["product.ts", "accepted.test.ts"]) assert.equal(existsSync(join(worktree, path)), false);
  const { history: { original: { dir } } } = launchRecord(worktree).verification as { history: { original: { dir: string } } };
  assert.ok(String(stopped.detail).includes(dir));
  for (const [path, text] of Object.entries(files)) assert.equal(readFileSync(join(dir, path), "utf8"), text);
  assertSucceeded(run(f, (stopped.next as { args: string[] }).args));
  assert.equal(read("accepted.test.ts"), sampleTest("test"));
  assert.equal(roles().filter(role => role === "verify").length, 1);
  assert.equal(read("implementation.ts"), "kept");
  assert.equal(roles().filter(role => role === "implement").length, 1);
  assert.equal(readFileSync(join(dir, "product.ts"), "utf8"), "wrong");
});

test("resume checks the saved patch even when its path list claims only tests", () => {
  const { start, resume, f, read } = setup({ implement: [{ exit: 1 }, IMPLEMENTED] });
  assertStopped(start(), "child-failed");
  rewriteLaunch(f, stored => {
    const record = stored.verification as { patch: string };
    return { ...stored, verification: { ...record, patch: record.patch.replaceAll("result.test.ts", "other.ts") } };
  });
  const stopped = assertStopped(resume(), "verification-non-test");
  assert.match(String(stopped.detail), /other.ts/);
  assert.equal(read("CHANGE.md"), "implement 1\n");
});

test("a newly agreed Issue still rejects a mixed reread without losing earlier work", () => {
  const { start, f, worktree, read } = setup({
    verify: [{ files: { "first.test.ts": sampleTest("original") }, reply: verified },
      { files: { "second.spec.ts": sampleTest("new"), "source.ts": "invalid" }, reply: verified }],
    compare: [0, 1].map(() => ({ reply: { session_id: "other", result: JSON.stringify({ reason: "covered", findings: [] }) } })),
    reread: [{ ...IMPLEMENTED, files: { "feature.ts": "revised" } }],
    self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self], independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
  });
  assertSucceeded(start());
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  const revised = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  const stopped = assertStopped(run(f, (revised.next as { args: string[] }).args), "verification-non-test", "resume");
  assert.match(String(stopped.detail), /source.ts/);
  assert.equal(read("first.test.ts"), sampleTest("original"));
  assert.equal(read("feature.ts"), "revised");
  for (const path of ["source.ts", "second.spec.ts"]) assert.equal(existsSync(join(worktree, path)), false);
  assertSucceeded(run(f, ["resume", worktree]));
  assert.equal(read("feature.ts"), "revised");
  assert.equal(read("second.spec.ts"), sampleTest("new"));
  assert.equal(roundCalls(f).filter(call => call.role === "reread").length, 1);
});

const finding = (kind: string, example: string, paths?: string[]) =>
  ({ kind, clause: "same agreement", example, reason: "distinguish outcomes", remaining: "review the input", paths, targets: kind === "test" ? paths?.map(path => ({ path, name: example, id: editId(path,"wrong") })) : undefined });
const draft = (session_id: string, expected: string, findings: unknown[] = []) =>
  ({ session_id, result: JSON.stringify({ expected, findings }) });
const comparison = (session_id: string, ...findings: unknown[]) =>
  ({ reply: { session_id, result: JSON.stringify({ reason: "checked the gap against the assertion", findings }) } });
const summary = finding("summary", "only the agreement must be continuous");

test("reconsideration keeps a correct test and resumes comparison without recreating the draft", () => {
  const { start, resume, worktree, roles, read } = setup({
    verify: [
      { files: { "gap.test.ts": sampleTest("[1,2,4]") }, reply: draft("v", "continuous") },
      { reply: draft("v2", "continuous agreement only") },
    ],
    compare: [{ exit: 1 }, comparison("c", summary), comparison("c2")],
  });
  assertStopped(start(), "verification-failed");
  assertSucceeded(resume());
  assert.equal(read("gap.test.ts"), sampleTest("[1,2,4]"));
  const record = launchRecord(worktree).verification as { history: { original: { expected: string }; correction: { expected: string } } };
  assert.equal(record.history.original.expected, "continuous");
  assert.equal(record.history.correction.expected, "continuous agreement only");
  const calls = roles().slice(0, 6);
  assert.equal(calls.filter(role => role === "implement").length, 1);
  assert.deepEqual(calls.filter(role => role !== "implement"), ["verify", "compare", "compare", "verify", "compare"]);
});

test("wrong assertions and missing checks are corrected together, executed and independently rechecked", () => {
  const correct = 'import { test, expect } from "bun:test"; import { allowed } from "./value"; test("below",()=>expect(allowed(9)).toBe(true));';
  const extra = correct.replace("below", "above").replace("allowed(9)", "allowed(11)").replace("true", "false");
  const { start, worktree, read } = setup({
    verify: [
      { files: { "gap.test.ts": "wrong" }, reply: draft("v", "no stop") },
      { files: { "gap.test.ts": correct, "extra.test.ts": extra }, reply: draft("v2", "stop") },
    ],
    compare: [comparison("c", finding("test", "gap", ["gap.test.ts"]), finding("coverage", "missing case", ["extra.test.ts"])), comparison("c2")],
  }, true);
  assertSucceeded(start());
  const { history } = launchRecord(worktree).verification as { history: { execution: { code: number; files: {path: string; verified: boolean}[] }; original: { patch: string } } };
  assert.equal(history.execution.code, 0);
  assert.deepEqual(history.execution.files.filter(file => file.verified).map(file => file.path), ["extra.test.ts", "gap.test.ts"]);
  assert.match(history.original.patch, /wrong/);
  assert.equal(read("gap.test.ts"), correct);
  assert.equal(read("extra.test.ts"), extra);
});

test("pre-test ambiguity and missing inputs survive a split recheck and repeated resume", () => {
  const v1 = finding("question", "save or reject require");
  const table = finding("technical", "missing V7–V10 mapping");
  const { start, resume, roles } = setup({
    verify: [{ reply: draft("v", "no repair", [v1, table]) }, { reply: draft("v2", "no repair", [v1]) }],
    compare: [comparison("c", table), comparison("c2", table)],
  });
  for (const result of [start(), resume(), resume()]) {
    const problem = assertStopped(result, "verification-conflict", "ask");
    assert.match(String(problem.detail), /save or reject/);
    assert.match(String(problem.detail), /V7–V10/);
  }
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify", "compare"]);
});

test("summary corrections cannot replace tests or consume another attempt after interruption", () => {
  const { start, resume, roles } = setup({
    verify: [
      { files: { "gap.test.ts": sampleTest("kept") }, reply: draft("v", "continuous") },
      { files: { "gap.test.ts": "changed" }, reply: draft("v2", "continuous agreement only") },
    ],
    compare: [comparison("c", summary)],
  });
  assertStopped(start(), "verification-failed");
  assertStopped(resume(), "verification-failed");
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify"]);
});

test("missing revisions stay technical while runnable tests are kept", () => {
  const missing = finding("technical", "13c4bdf available but not a42c7e9 or old reviews");
  const { start, resume, roles, worktree } = setup({
    verify: [
      { files: { "available.test.ts": "available" }, reply: draft("v", "base only", [missing]) },
      { reply: draft("v2", "base only", [missing]) },
    ],
    compare: [comparison("c", missing), comparison("c2", missing)],
  });
  for (const reply of [start(), resume()]) assertStopped(reply, "verification-technical", "report");
  const record = launchRecord(worktree).verification as { history: { correction: { patch: string } } };
  assert.match(record.history.correction.patch, /available.test.ts/);
  assert.equal(existsSync(join(worktree, "available.test.ts")), false);
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify", "compare"]);
});

test("a reused comparison session cannot certify its own correction on resume", () => {
  const { start, resume, roles } = setup({
    verify: [
      { files: { "gap.test.ts": sampleTest("kept") }, reply: draft("v", "continuous") },
      { reply: draft("v2", "continuous agreement only") },
    ],
    compare: [comparison("c", summary), comparison("c")],
  });
  assertStopped(start(), "verification-failed");
  assertStopped(resume(), "verification-failed");
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify", "compare"]);
});

test("a changed agreement during reconsideration invalidates both judgments", () => {
  const { start, resume, roles } = setup({
    verify: [
      { files: { "gap.test.ts": sampleTest("kept") }, reply: draft("v", "continuous") },
      { issue: { ...ISSUE_REPLY, body: "new agreement" }, reply: draft("v2", "continuous agreement only") },
    ],
    compare: [comparison("c", summary), comparison("c2")],
  });
  assertStopped(start(), "requirements-changed");
  assertStopped(resume(), "requirements-changed");
  assert.ok(!roles().some(role => ["self", "independent", "continue"].includes(role)));
});

test("a missing agreed export can be explained only after remeasurement", () => {
  const path = "limit.test.ts";
  const { start, resume, roles, worktree } = setup({
    verify: [
      { files: { [path]: "wrong" }, reply: draft("v", "limit") },
      { files: { [path]: 'import {test,expect} from "bun:test"; import {limit} from "./value"; test("limit",()=>expect(limit).toBe(10));' }, reply: draft("v2", "limit is ten") },
    ],
    compare: [comparison("c", finding("test", "limit", [path])), { reply: { session_id: "c2", result: JSON.stringify({
      reason: "new API", expectedFailures: { [path]: "value.ts lacks the agreed limit export" }, findings: [],
    }) } }],
    implement: [{ exit: 1 }, { exit: 1 }],
  }, true, "## 範囲\n\n- Add a named export limit to value.ts with numeric value 10.");
  const first = assertStopped(start(), "verification-technical", "report");
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify"]);
  const attempts = roles().filter(role => role === "implement").length;
  assert.ok(attempts <= 1);
  assert.match((first.next as { instruction: string }).instruction, /resume/);
  assertStopped(resume(), "child-failed");
  const calls = roles();
  assert.equal(calls.filter(role => role === "implement").length, attempts + 1);
  assert.deepEqual(calls.filter(role => role !== "implement"), ["verify", "compare", "verify", "compare"]);
  const { history, patch } = launchRecord(worktree).verification as { history: { execution: { files: { verified: boolean; cases: unknown[] }[] } }; patch: string };
  assert.match(patch, /import .*limit/);
  assert.equal(history.execution.files[0].verified, false);
  assert.deepEqual(history.execution.files[0].cases, []);
});

test("an unexplained failed rerun cannot be waived by a clean comparison", () => {
  const { start, resume, roles } = setup({
    verify: [
      { files: { "gap.test.ts": "wrong" }, reply: draft("v", "no stop") },
      { files: { "gap.test.ts": 'throw new Error("missing fixture");' }, reply: draft("v2", "stop") },
    ],
    compare: [comparison("c", finding("test", "gap", ["gap.test.ts"])), comparison("c2")],
  });
  const stopped = assertStopped(start(), "verification-technical", "report");
  assert.match(String(stopped.detail), /missing fixture/);
  for (const result of [resume(), resume()]) {
    const stop = assertStopped(result, "verification-technical", "report");
    assert.match(String(stop.detail), /recheck is exhausted/);
    const { execution } = JSON.parse(String(stop.detail));
    assert.equal(execution.discarded.length, 1);
    assert.notDeepEqual(execution.files[0].command, execution.discarded[0].command);
    for (const attempt of [execution.files[0], execution.discarded[0]]) {
      assert.ok(attempt.command.includes("./gap.test.ts"));
      assert.equal(attempt.code, 1);
      assert.match(attempt.output, /missing fixture/);
    }
  }
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify", "compare"]);
});

test("a pre-test conflict still requires reconsideration when the first comparison finds no objection", () => {
  const v9 = finding("question", "save or reject waive while the violation continues");
  const { start, resume, roles, worktree } = setup({
    verify: [
      { files: { "known.test.ts": "determined" }, reply: { session_id: "v", result: JSON.stringify({ conflict: v9.example }) } },
      { reply: draft("v2", "known case only", [v9]) },
    ],
    compare: [comparison("c"), comparison("c2")],
  });
  for (const result of [start(), resume()]) {
    const stopped = assertStopped(result, "verification-conflict", "ask");
    assert.ok(String(stopped.detail).includes(v9.example));
  }
  assert.equal(existsSync(join(worktree, "known.test.ts")), false);
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify", "compare"]);
});

test("a failed installation records the remaining question and resumes only execution", () => {
  const question = finding("question", "save or reject require");
  const path = "correct.test.ts";
  const { f, start, resume, roles, worktree } = setup({
    verify: [
      { files: { [path]: "wrong" }, reply: draft("v", "known") },
      { files: { [path]: 'import test from "node:test"; test("known",()=>{});' }, reply: draft("v2", "known", [question]) },
    ],
    compare: [comparison("c", finding("test", "wrong", [path])), comparison("c2")],
  }, true);
  const bun = join(f.bin, "bun");
  const script = readFileSync(bun, "utf8");
  writeFileSync(bun, script.replace("&& exit 0", '&& [ -f correct.test.ts ] && { echo offline; exit 1; }\n[ "$1" = install ] && exit 0'));
  const stopped = assertStopped(start(), "verification-conflict", "ask");
  assert.match(String(stopped.detail), /offline/);
  assert.match(String(stopped.detail), /save or reject/);
  assert.match(JSON.stringify(launchRecord(worktree).verification), /offline/);
  writeFileSync(bun, script);
  assertStopped(resume(), "verification-conflict", "ask");
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify", "compare"]);
});

test("rejected recheck keeps the actual conflict on resume", () => {
  const { start, resume, roles } = setup({
    verify: [{ files: { "gap.test.ts": "known" }, reply: draft("v", "known") }, { reply: draft("v2", "known") }],
    compare: [comparison("c", summary), { reply: {session_id:"c2",result:JSON.stringify({reason:"partial",findings:[],conflict:"unresolved saving"})} }],
  });
  const problem = assertStopped(start(), "verification-failed");
  assert.match(String(problem.detail), /unresolved saving/);
  assert.equal(assertStopped(resume(), "verification-failed").detail, problem.detail);
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify","compare","verify","compare"]);
});

test("a successful return to A repeats verification, integration and review even with the original tree", () => {
  const { f, start, worktree } = setup({});
  assertSucceeded(start());
  const change = (body: string) => {
    fakeGh(f, { ...ISSUE_REPLY, body });
    const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
    return run(f, (plan.next as {args:string[]}).args);
  };
  fakeRounds(f, {
    verify: [{}, {exit:1}, {files:{"result.test.ts":sampleTest("verify 0")},reply:verified}],
    compare: [{}, comparison("new")], reread:[IMPLEMENTED],
    self: [{}, ...CLEAN_REVIEWS.self], independent: [{}, ...CLEAN_REVIEWS.independent],
  });
  assertStopped(change(ISSUE_REPLY.body + " B"), "verification-failed");
  assertSucceeded(change(ISSUE_REPLY.body));
  const record = launchRecord(worktree);
  assert.equal((record.rereads as unknown[]).length, 1);
  assert.equal((record.reviews as unknown[]).length, 2);
});

test("an npm script ignoring the corrected file cannot provide evidence", () => {
  const { f, roles } = setup({
    verify: [
      {files:{"check.test.ts":"wrong"},reply:draft("v","known")},
      {files:{"check.test.ts":"corrected"},reply:draft("v2","known")},
    ],
    compare:[comparison("c",finding("test","boundary",["check.test.ts"])),{reply:{session_id:"c2",result:JSON.stringify({reason:"base",expectedFailure:"expected",findings:[]})}}],
  });
  writeFileSync(join(f.bin, "npm"), "#!/bin/sh\nexit 0\n",{mode:0o755});
  commitToBase(f,{"package-lock.json":"{}", "package.json":JSON.stringify({scripts:{test:"true"}})});
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  assertStopped(run(f,(plan.next as {args:string[]}).args),"verification-technical","report");
  assertStopped(run(f, ["resume", worktreeOf(f)]), "verification-technical", "report");
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify"]);
});

test("a measured assertion failure on the base can be explained on recheck", () => {
  const { start, roles } = setup({
    verify: [{files:{"acceptance.test.ts":"wrong"},reply:draft("v","deny")}, {acceptance:true,reply:draft("v2","allow")}],
    compare:[comparison("c",finding("test","ten",["acceptance.test.ts"])),{reply:{session_id:"c2",result:JSON.stringify({
      reason:"boundary",expectedFailure:"base denies ten",findings:[],
    })}}],
    implement:[{exit:1}],
  }, true);
  assertStopped(start(),"child-failed");
  assert.ok(roles().includes("implement"));
});

test("checkout failure before recheck resumes without using another correction", () => {
  const { f, start, resume, roles, read } = setup({
    verify: [
      { files: { "gap.test.ts": sampleTest("kept") }, reply: draft("v", "continuous") },
      { reply: draft("v2", "continuous agreement only") },
    ],
    compare: [comparison("c", summary), comparison("c2")],
  });
  interceptGit(f, 'if [ "$1" = fetch ] && [ -f "$LOGS/verify-1-stdin" ]; then exit 1; fi');
  assertStopped(start(), "verification-failed");
  interceptGit(f, "");
  assertSucceeded(resume());
  assert.equal(read("gap.test.ts"), sampleTest("kept"));
  const calls = roles().slice(0, 5);
  assert.equal(calls.filter(role => role === "implement").length, 1);
  assert.deepEqual(calls.filter(role => role !== "implement"), ["verify", "compare", "verify", "compare"]);
});

test("an entirely undecided agreement remains a question after the second assessment", () => {
  const question = finding("question", "accept or reject input 7");
  const { start, resume, roles } = setup({
    verify: [{ reply: draft("v", "", [question]) }, { reply: draft("v2", "", [question]) }],
    compare: [comparison("c", question), comparison("c2")],
  });
  for (const result of [start(), resume()]) {
    assert.match(String(assertStopped(result, "verification-conflict", "ask").detail), /input 7/);
  }
  assert.deepEqual(roles().filter(role => role !== "implement"), ["verify", "compare", "verify", "compare"]);
});

for (const failure of [{ exit: 1 }, comparison("v2")]) {
  test("recheck failure retains the unresolved decision " + JSON.stringify(failure), () => {
    const question = finding("question", "V1 save versus reject");
    const { start, resume, roles } = setup({
      verify: [{ files: { "known.test.ts": "valid" }, reply: verified }, { reply: draft("v2", "known", [question]) }],
      compare: [comparison("c", summary), failure, comparison("recovered")],
    });
    const retry = "exit" in failure;
    const stop = retry ? assertStopped(start(), "verification-technical", "resume") : assertStopped(start(), "verification-conflict", "ask");
    assert.match(String(stop.detail), /V1 save versus reject/);
    const resumed = assertStopped(resume(), "verification-conflict", "ask");
    assert.match(String(resumed.detail), /V1 save versus reject/);
    if (!retry) {
      assert.match(String(stop.detail), /technical/);
      assert.equal(resumed.detail, stop.detail);
    }
    assert.equal(roles().filter(role => role === "compare").length, retry ? 3 : 2);
  });
}

const twoCorrections = (first: string, second: string, objections: unknown[] = []) => setup({
  verify: [
    { files: { "a.test.ts": "wrong", "b.test.ts": "wrong" }, reply: verified },
    { files: { "a.test.ts": first, "b.test.ts": second }, reply: draft("v2", "fixed") },
  ],
  compare: [comparison("c", finding("test", "both", ["a.test.ts", "b.test.ts"])), comparison("c2", ...objections)],
}, true);

const passing = 'import test from "node:test";test("check",()=>{});';
const mixedErrors = 'import {test,expect} from "bun:test";test("both",()=>expect(1).toBe(2));Promise.reject(Error("outside"));';

test("independent remeasurement rejects a failure mixed with an error outside tests", () => {
  const { start, worktree } = twoCorrections(mixedErrors, passing);
  assertStopped(start(), "verification-technical");
  const verification = launchRecord(worktree).verification as { history: { execution: { files: { path: string; verified: boolean }[] } } };
  assert.equal(verification.history.execution.files.find(file => file.path === "a.test.ts")?.verified, false);
});

test("integration rejects a failure mixed with an error outside tests", () => {
  const { start, roles } = setup({ implement: [{ ...IMPLEMENTED, files: { "extra.test.ts": mixedErrors } }] });
  const stopped = assertStopped(start(), "verification-technical");
  assert.match(String(stopped.detail), /Unhandled error outside a testcase in extra.test.ts/);
  assert.ok(!roles().includes("self"));
});

for (const skipped of [true, false]) {
  test("partial execution resumes at the interrupted file, skipped=" + skipped, () => {
    const { f, start, resume, worktree, roles } = twoCorrections(skipped ? passing.replace("()=>", "{skip:true},()=>") : passing, passing);
    const bun = join(f.bin, "bun");
    const script = readFileSync(bun, "utf8");
    writeFileSync(bun, script.replace("exec ", '[ "$2" = ./b.test.ts ] && sleep 6\nexec '));
    const stopped = assertStopped(start({ LAUNCH_PROOF_TIMEOUT_MS: "1000" }), "verification-technical");
    assert.match(String(stopped.detail), /Timed out/);
    assert.match(String(stopped.detail), /b.test.ts/);
    if (skipped) assert.match(String(stopped.detail), /a.test.ts/);
    const files = () => (launchRecord(worktree).verification as { history: { execution: { files: unknown[] } } }).history.execution.files;
    const first = files();
    assert.equal(first.length, 1);
    writeFileSync(bun, script);
    if (skipped) assertStopped(resume(), "verification-technical");
    else assertSucceeded(resume());
    assert.equal(files().length, 2);
    if (skipped) {
      assert.notDeepEqual(files()[0], first[0]);
      assert.equal(roles().filter(role => role === "compare").length, 1);
    } else assert.deepEqual(files()[0], first[0]);
  });
}

for (const kind of ["technical", "test"]) {
  test(kind + " evidence for A cannot explain B's exit", () => {
    const failing = passing.replace("{}", '{throw Error("failure")}');
    const { start } = twoCorrections(failing, failing, [finding(kind, "only A", ["a.test.ts"])]);
    const stop = assertStopped(start(), "verification-technical");
    assert.match(String(stop.detail), /only A/);
    assert.match(String(stop.detail), /b.test.ts/);
  });
}

const legacyMatch = (f: ReturnType<typeof fixture>) => rewriteLaunch(f, stored => {
  const { issue_digest, base, dir, session_id, expected, paths, patch } = stored.verification as Record<string, unknown>;
  return { ...stored, verification: { issue_digest, base, dir, session_id, expected, paths, patch } };
});

test("legacy review cannot bypass interrupted direct assessment", () => {
  const { f, start, resume } = setup({compare:[comparison("c"), {exit:1}, {exit:1}]});
  assertSucceeded(start());
  legacyMatch(f);
  assertStopped(resume(), "verification-failed");
  assertStopped(resume(), "verification-failed");
  assert.match(readFileSync(join(f.logs, "compare-2-stdin"), "utf8"), /result.test.ts/);
});

for (const wrong of [false, true]) {
  test("legacy summary match requires direct comparison, wrong=" + wrong, () => {
    const { start, resume, roles, f, read } = setup({
      verify: [{files:{"ten.test.ts":sampleTest(String(!wrong))}, reply:verified}, {exit:1}],
      compare: [comparison("c"), wrong ? comparison("fresh", {...finding("test","ten",["ten.test.ts"]),targets:[{path:"ten.test.ts",name:"false",id:editId("ten.test.ts",sampleTest("false"),'test("false", () => {});'), replacement:null}]}) : comparison("fresh")],
      implement: [{exit:1}, IMPLEMENTED],
    });
    assertStopped(start(), "child-failed");
    legacyMatch(f);
    assert.ok(joinTests(preparedAt(worktreeOf(f))!, "worker"));
    if (wrong) assertStopped(resume(), "verification-technical", "resume");
    else {
      assertSucceeded(resume());
      assert.equal(read("ten.test.ts"), sampleTest("true"));
    }
    assert.match(readFileSync(join(f.logs,"compare-1-stdin"), "utf8"), /ten.test.ts/);
    assert.equal(roles().slice(3).find(role => role !== "implement"), "compare");
  });
}

for (const target of ["ten & below", "other", "absent"]) {
  test("partial skip checks the named correction " + target, () => {
    const path = "boundary.test.ts";
    const file = 'import test from "node:test";test("other",{skip:true},()=>{});test("ten & below",()=>{});';
    const { start, worktree } = setup({
      verify: [{ files: { [path]: "wrong" }, reply: verified }, {
        files: { [path]: file },
        reply: { session_id: "v2", result: JSON.stringify({ expected: "ten & below", findings: [], correctedCases: { [path]: [target] } }) },
      }],
      compare: [comparison("c", finding("test", "ten & below", [path])), comparison("c2")],
    });
    if (target === "ten & below") assertSucceeded(start());
    else assertStopped(start(), "verification-technical");
    const { history } = launchRecord(worktree).verification as { history: { execution: { files: { cases: unknown[] }[] } } };
    assert.deepEqual(history.execution.files[0].cases, [
      { name: "other", suite: "", assertions: "0", skipped: true, failed: false },
      { name: "ten & below", suite: "", assertions: "0", skipped: false, failed: false },
    ]);
  });
}

test("mixed draft stays out of all comparison and correction inputs", async () => {
  const { start, worktree } = setup({verify:[{exit:1}]});
  assertStopped(start(), "verification-failed");
  let count = 0;
  const assess = () => verify(preparedAt(worktree)!, ISSUE_REPLY.body, async (dir, prompt) => {
    if (++count === 1) {
      writeFileSync(join(dir, "README.md"), "private edit");
      writeFileSync(join(dir, "product.ts"), "private change");
      writeFileSync(join(dir, "ten.test.ts"), "independent");
      return verified;
    }
    assert.equal(readFileSync(join(dir, "README.md"), "utf8"), "readme\n");
    assert.equal(existsSync(join(dir, "product.ts")), false);
    assert.equal(readFileSync(join(dir, "ten.test.ts"), "utf8"), "independent");
    assert.doesNotMatch(prompt, /private edit|private change|product\.ts/);
    if (count === 2) return comparison("c", summary).reply;
    return count === 3 ? draft("v2", "complete") : comparison("c2").reply;
  });
  assert.equal((await assess())?.reason, "verification-non-test");
  assert.equal(await assess(), null);
  assert.equal(count, 4);
});

test("recheck cannot discard missing coverage reported outside findings", () => {
  const { start, resume } = setup({
    verify: [{ files: { "ten.test.ts": "known" }, reply: verified }, { reply: draft("v2", "ten") }],
    compare: [comparison("c", summary), { reply: { session_id: "c2", result: JSON.stringify({
      reason: "ten covered", findings: [], missingCoverage: [{ path: "ten.test.ts", reason: "zero is untested" }],
    }) } }],
  });
  const problem = assertStopped(start(), "verification-failed");
  assert.match(String(problem.detail), /zero is untested/);
  assert.equal(assertStopped(resume(), "verification-failed").detail, problem.detail);
});

for (const stage of ["comparison", "correction"]) {
  test(stage + " failure reports both unresolved inputs", () => {
    const question = finding("question", "V1 save or reject");
    const missing = finding("technical", "V9 mapping unavailable");
    const { start, resume } = setup({
      verify: [{ reply: draft("v", "", stage === "comparison" ? [question, missing] : [question]) }, { reply: draft("c", "invalid shared session") }],
      compare: [stage === "comparison" ? { exit: 1 } : comparison("c", missing), comparison("c", missing)],
    });
    for (const result of [start(), resume()]) {
      const stop = assertStopped(result, "verification-conflict", "ask");
      assert.match(String(stop.detail), /V1 save or reject/);
      assert.match(String(stop.detail), /V9 mapping unavailable/);
      assert.match(String(stop.detail), /exited 1|Invalid correction/);
    }
  });
}

for (const fault of ["no cases", "edited test", "edited base"]) {
  test("remeasure only the affected file after " + fault, () => {
    const { start, resume, worktree, roles, f } = twoCorrections(passing, passing);
    const bun = join(f.bin, "bun");
    const script = readFileSync(bun, "utf8");
    const path = fault === "edited base" ? "value.ts" : "b.test.ts";
    const action = fault === "no cases" ? "echo offline; exit 1" : "echo >> " + path;
    writeFileSync(bun, script.replace("exec ", 'if [ "$2" = ./b.test.ts ]; then ' + action + '; fi\nexec '));
    const stopped = start();
    const record = () => (launchRecord(worktree).verification as {history:{correction:{dir:string},execution:{files:{command:string[]}[]}}}).history;
    const { correction, execution } = record();
    assertStopped(stopped, "verification-technical");
    assert.deepEqual(roles().filter(role => role !== "implement"), ["verify","compare","verify"]);
    writeFileSync(bun, script);
    if (fault !== "no cases") {
      const file = join(correction.dir, path);
      writeFileSync(file, readFileSync(file, "utf8").slice(0,-1));
    }
    assertSucceeded(resume());
    assert.deepEqual(record().execution.files[0], execution.files[0]);
    assert.notDeepEqual(record().execution.files[1].command, execution.files[1].command);
    assert.equal(roles().filter(role => role === "compare").length, 2);
  });
}

for (const conflict of [true, false]) {
  test("legacy acceptance waits for integration after reread, conflict=" + conflict, () => {
    const path = "ten.test.ts";
    const { f, start, resume, read } = setup({
      verify: [{files:{[path]:sampleTest("old")},reply:verified},{files:{[path]:sampleTest("check")},reply:draft("v2","fixed")}],
      compare: [comparison("c"), comparison("fresh",{ ...finding("test","ten",[path]), targets: [{path, name:"old", replacement:{name:"check"}, id:editId(path,sampleTest("old"),'"old"')}] }), comparison("again")],
      reread: conflict ? [{...IMPLEMENTED, change:false}, {...IMPLEMENTED, change:false}] : [{exit:1},{exit:1}],
    });
    assertSucceeded(start());
    legacyMatch(f);
    for (const result of [resume(), resume()]) assertStopped(result, conflict ? "test-conflict" : "child-failed");
    assert.equal(read(path), sampleTest("old"));
    assert.equal(roundCalls(f).filter(call => call.role === "reread").length, conflict ? 1 : 2);
  });
}

test("mixed notice retains both assessments and resumes once", () => {
  const question = finding("question", "save or reject V1");
  const missing = finding("technical", "missing V9 mapping");
  const { start, resume, read, roles } = setup({
    verify: [
      {
        files: { "a.test.ts": passing, "product.ts": "excluded" },
        reply: draft("v", "known", [question]),
      },
      { reply: draft("v2", "resolved") },
    ],
    compare: [comparison("c", missing), comparison("c2")],
  });
  const stop = assertStopped(start(), "verification-non-test", "resume");
  for (const text of [question.example, missing.example, missing.remaining, "product.ts"])
    assert.ok(String(stop.detail).includes(text));
  assertSucceeded(resume());
  assert.equal(read("a.test.ts"), passing);
  assert.equal(roles().filter((role) => role === "verify").length, 2);
});

for (const result of ["failure", "error", "pass"]) {
  test("zero exit preserves JUnit " + result, () => {
    const { f } = setup({
      verify: [
        { files: { "check.test.ts": "wrong" }, reply: verified },
        { files: { "check.test.ts": passing }, reply: draft("v2", "correct") },
      ],
      compare: [comparison("c", finding("test", "boundary", ["check.test.ts"])), comparison("c2")],
      implement: [{ exit: 1 }],
    });
    const body = result === "pass" ? "" : "<" + result + "/>";
    writeFileSync(
      join(f.bin, "npm"),
      '#!/bin/sh\n[ "$1" = test ] || exit 0\nfor arg; do :; done\necho \'<testcase file="check.test.ts" name="check">' +
        body +
        '</testcase>\' > "${arg#--reporter-outfile=}"\n',
      { mode: 0o755 },
    );
    commitToBase(f, {
      "package-lock.json": "{}",
      "package.json": JSON.stringify({ scripts: { test: "true" } }),
    });
    const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
    const outcome = run(f, (plan.next as { args: string[] }).args);
    if (result === "pass") assertStopped(outcome, "child-failed");
    else
      assert.match(
        String(assertStopped(outcome, "verification-technical").detail),
        new RegExp("JUnit " + result),
      );
  });
}

for (const replace of [true, false]) {
  test("resolved doubt can only add to an existing independent test, replace=" + replace, () => {
    const original = passing + "\n";
    const changed = (replace ? "" : original) + 'test("resolved",()=>{});\n';
    const { start, read } = setup({
      verify: [
        {
          files: { "known.test.ts": original },
          reply: draft("v", "known", [finding("question", "ten")]),
        },
        { files: { "known.test.ts": changed }, reply: draft("v2", "resolved") },
      ],
      compare: [comparison("c"), comparison("c2")],
    });
    if (replace)
      assert.match(
        String(assertStopped(start(), "verification-conflict").detail),
        /Invalid correction scope/,
      );
    else {
      assertSucceeded(start());
      assert.equal(read("known.test.ts"), changed);
    }
  });
}

for (const mode of ["empty", "product", "still missing"]) {
  test("one chance to supply missing tests: " + mode, () => {
    const { start, resume, roles, read } = setup({
      verify: [
        { files: mode === "product" ? { "product.ts": "excluded" } : {}, reply: verified },
        {
          files: mode === "still missing" ? {} : { "new.test.ts": passing },
          reply: draft("v2", "known"),
        },
      ],
      compare: [comparison("c"), comparison("c2")],
    });
    if (mode === "product") assertStopped(start(), "verification-non-test", "resume");
    if (mode === "still missing") {
      for (const reply of [start(), resume()]) assertStopped(reply, "verification-failed");
    } else {
      assertSucceeded(mode === "product" ? resume() : start());
      assert.equal(read("new.test.ts"), passing);
    }
    assert.equal(roles().filter((role) => role === "verify").length, 2);
    assert.equal(roles().filter((role) => role === "compare").length, 2);
  });
}

test("without installation the first rerun uses one preflight tree after the correction snapshot", () => {
  const { f, start } = setup({
    verify: [
      { files: { "case.test.ts": "wrong" }, reply: verified },
      { files: { "case.test.ts": passing }, reply: draft("v2", "fixed") },
    ],
    compare: [comparison("c", finding("test", "wrong", ["case.test.ts"])), comparison("c2")],
  });
  interceptGit(
    f,
    'if echo " $* " | grep -q " write-tree " && [ -f .git/tests.patch ] && [ -f case.test.ts ] && [ ! -d .git/execution-* ]; then echo tree >> "$LOGS/preflight"; fi',
  );
  assertSucceeded(start());
  assert.equal(readFileSync(join(f.logs, "preflight"), "utf8"), "tree\n");
});

for (const kind of ["question", "coverage"]) {
  for (const newline of ["", "\n"]) {
    test("comparator addition preserves bytes " + kind + JSON.stringify(newline), () => {
      const original = passing + newline;
      const added = original + '\ntest("resolved",()=>{});';
      const { start, read } = setup({
        verify: [
          { files: { "known.test.ts": original }, reply: verified },
          { files: { "known.test.ts": added }, reply: draft("v2", "both") },
        ],
        compare: [comparison("c", finding(kind, "ten", ["known.test.ts"])), comparison("c2")],
      });
      assertSucceeded(start());
      assert.equal(read("known.test.ts"), added);
    });
  }
}

for (const kind of ["question", "technical", "coverage"]) {
  test("rejected correction preserves evidence for " + kind, () => {
    const question = finding("question", "new save versus reject");
    const missing = finding("technical", "new missing map");
    const { start, resume, worktree } = setup({
      verify: [
        { files: { "known.test.ts": passing }, reply: verified },
        {
          files: { "known.test.ts": passing.replace("check", "replacement") },
          reply: draft("v2", "new evidence", [question, missing]),
        },
      ],
      compare: [comparison("c", finding(kind, "ten", ["known.test.ts"]))],
    });
    for (const result of [start(), resume()]) {
      const stop = assertStopped(result, "verification-conflict", "ask");
      for (const value of [question.example, missing.example, "Invalid correction scope"])
        assert.ok(String(stop.detail).includes(value));
    }
    assert.match(JSON.stringify(launchRecord(worktree).verification), /new evidence/);
    assert.equal(existsSync(join(worktree, "known.test.ts")), false);
  });
}

for (const during of ["comparison", "implementation"]) {
  test("observed drift invalidates A before agreement on B during " + during, () => {
    const issue = { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" };
    const { f, start, resume, read, roles } = setup({
      verify: [
        { files: { "old.test.ts": "old" }, reply: verified },
        { files: { "new.test.ts": sampleTest("new") }, reply: draft("v2", "fresh") },
      ],
      compare: [
        { ...comparison("c"), ...(during === "comparison" ? { issue } : {}) },
        comparison("c2"),
      ],
      implement: [
        { ...IMPLEMENTED, ...(during === "implementation" ? { issue } : {}) },
        IMPLEMENTED,
      ],
    });
    assertStopped(start(), "requirements-changed");
    fakeGh(f, ISSUE_REPLY);
    assertSucceeded(resume());
    assert.equal(read("new.test.ts"), sampleTest("new"));
    assert.equal(roles().filter((role) => role === "compare").length, 2);
  });
}

for (const replace of [false, true]) {
  test("initial question preserves an unterminated assertion, replace=" + replace, () => {
    const original =
      'import test from "node:test"; import assert from "node:assert/strict"; test("one",()=>assert.equal(1,1));';
    const changed =
      (replace ? original.replace("1,1", "2,2") : original) +
      '\ntest("two",()=>assert.equal(2,2));';
    const { start, read } = setup({
      verify: [
        {
          files: { "known.test.ts": original },
          reply: draft("v", "known", [finding("question", "two")]),
        },
        { files: { "known.test.ts": changed }, reply: draft("v2", "both") },
      ],
      compare: [comparison("c"), comparison("c2")],
    });
    if (replace) assertStopped(start(), "verification-conflict");
    else {
      assertSucceeded(start());
      assert.equal(read("known.test.ts"), changed);
    }
  });
}

for (const phase of ["comparison", "recheck", "edited recheck", "invalid case names"]) {
  test("invalid response keeps independent evidence during " + phase, () => {
    const issues = [
      finding("question", "V1 save or reject"),
      finding("technical", "V7 mapping absent"),
    ];
    const edited = phase === "edited recheck";
    const invalid = (session_id: string) => ({
      files: edited ? { "known.test.ts": "unauthorized" } : {},
      reply: {
        session_id,
        result: JSON.stringify({
          reason: edited ? "undecided under clause seven" : "",
          findings: issues,
        }),
      },
    });
    const first = phase === "comparison";
    const correction =
      phase === "invalid case names"
        ? {
            session_id: "v2",
            result: JSON.stringify({
              expected: "updated",
              findings: issues,
              correctedCases: { "known.test.ts": "wrong" },
            }),
          }
        : draft("v2", "updated");
    const { start, resume, worktree } = setup({
      verify: [{ files: { "known.test.ts": passing }, reply: verified }, { reply: correction }],
      compare: first ? [invalid("c"), invalid("other")] : [comparison("c", summary), invalid("c2")],
    });
    for (const result of [start(), resume()]) {
      const stop = assertStopped(result, "verification-conflict", "ask");
      for (const issue of issues) assert.ok(String(stop.detail).includes(issue.example));
      if (edited) assert.match(String(stop.detail), /undecided under clause seven/);
      assert.match(String(stop.detail), /Invalid comparison|Invalid corrected case names/);
    }
    const record = launchRecord(worktree).verification;
    assert.match(JSON.stringify(record), /V7 mapping absent/);
    assert.equal(existsSync(join(worktree, "known.test.ts")), false);
  });
}

for (const field of ["seal", "issue_digest"]) {
  test("completed review cannot reuse invalid verification " + field, () => {
    const { start, resume, f } = setup({});
    assertSucceeded(start());
    rewriteLaunch(f, (stored) => ({
      ...stored,
      verification: { ...(stored.verification as object), [field]: "stale" },
    }));
    assertStopped(resume(), "verification-failed");
  });
}

test("return after completed review requires a new comparison and review", () => {
  const { start, resume, f, worktree } = setup({
    verify: [0, 1].map((n) => ({
      files: { "known.test.ts": passing },
      reply: draft("v" + n, "known"),
    })),
    compare: [comparison("c"), comparison("new")],
    reread: [{ ...IMPLEMENTED, change: false }],
    self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
    independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
  });
  assertSucceeded(start());
  rewriteLaunch(f, (stored) => ({ ...stored, no_publish: false }));
  const accepted = launchRecord(worktree);
  fakeGh(f, { ...ISSUE_REPLY, title: ISSUE_REPLY.title + " changed" });
  assertStopped(run(f, { action: "publishable", worktree }), "requirements-changed");
  assert.deepEqual(launchRecord(worktree), accepted);
  rewriteLaunch(f, (stored) => ({ ...stored, no_publish: true }));
  assertStopped(resume(), "requirements-changed");
  fakeGh(f, ISSUE_REPLY);
  assertSucceeded(resume());
  const record = launchRecord(worktree);
  assert.equal((record.reviews as unknown[]).length, 2);
  assert.equal(
    (record.verification as { history: { comparison: { session_id: string } } }).history.comparison
      .session_id,
    "new",
  );
});

test("a later clean comparison must address the rejected comparison's unresolved evidence", () => {
  const issue = finding("question", "unresolved input seven");
  const { start, resume, roles, f } = setup({
    verify: [{ files: { "known.test.ts": passing }, reply: verified }, { exit: 1 }],
    compare: [{ reply: { session_id: "bad", result: JSON.stringify({ findings: [issue] }) } }, comparison("clean")],
  });
  assertStopped(start(), "verification-conflict");
  const stop = assertStopped(resume(), "verification-technical", "resume");
  assert.ok(String(stop.detail).includes(issue.example));
  assert.ok(readFileSync(join(f.logs, "compare-1-stdin"), "utf8").includes(issue.example));
  assert.ok(!roles().some(role => ["self", "independent", "continue"].includes(role)));
});

for (const point of ["before review", "after review", "completion"]) {
  test("A to B to A at " + point + " invalidates verification, reread and review", () => {
    const issue = { ...ISSUE_REPLY, title: "changed title" };
    const clean = CLEAN_REVIEWS.self[0]!;
    const { f, worktree, start, resume } = setup({
      verify: [0, 1].map(n => ({ files: { "known.test.ts": passing }, reply: draft("v" + n, "known") })),
      compare: [comparison("c"), comparison("new")],
      reread: [{ ...IMPLEMENTED, change: false }],
      self: [clean, { ...clean, ...(point === "after review" ? { issue } : {}) }, clean],
      independent: Array(3).fill(CLEAN_REVIEWS.independent[0]),
    });
    assertSucceeded(start());
    if (point !== "after review") fakeGh(f, issue);
    assertStopped(point === "completion" ? resume() : run(f, ["resume", worktree, "--recover", "review"]), "requirements-changed");
    const invalidated = launchRecord(worktree);
    assert.equal(invalidated.agreement_generation, 1);
    fakeGh(f, ISSUE_REPLY);
    assertSucceeded(resume());
    const latest = launchRecord(worktree);
    assert.equal((latest.verification as {session_id: string}).session_id, "v1");
    assert.equal((latest.reviews as {agreement_generation:number}[]).at(-1)?.agreement_generation, 1);
    assert.ok(roundCalls(f).some(c => c.role === "reread"));
  });
}

test("a refused draft retains valid evidence and test bytes for a reasoned recovery", () => {
  const pending = finding("question", "ten included or excluded");
  const { start, resume, f, read, roles } = setup({
    verify: [
      { files: { "known.test.ts": passing, "product.ts": "excluded" }, reply: draft("bad", "known", [pending, {}]) },
      { reply: draft("new", "known") },
      { reply: draft("fixed", "ten is included by the inclusive bound") },
    ],
    compare: [comparison("c"), comparison("again")],
  });
  assertStopped(start(), "verification-conflict");
  assertSucceeded(resume());
  assert.equal(read("known.test.ts"), passing);
  for (const name of ["verify-1", "compare-0", "verify-2", "compare-1"]) {
    const prompt = readFileSync(join(f.logs, name + "-stdin"), "utf8");
    assert.ok(prompt.includes(pending.example));
    assert.doesNotMatch(prompt, /product\.ts/);
  }
  const calls = roles().slice(0, 6);
  assert.equal(calls.filter(role => role === "implement").length, 1);
  assert.deepEqual(calls.filter(role => role !== "implement"), ["verify", "verify", "compare", "verify", "compare"]);
});

test("a recovery cannot replace tests from a refused draft", () => {
  const { start, resume, roles } = setup({
    verify: [
      { files: { "known.test.ts": passing }, reply: draft("invalid", "known", [{}]) },
      { files: { "known.test.ts": "replacement" }, reply: draft("retry", "known") },
      { reply: draft("recover", "known") },
    ],
    compare: [comparison("checked")],
  });
  assertStopped(start(), "verification-failed");
  assert.match(String(assertStopped(resume(), "verification-failed").detail), /restored tests/);
  assert.ok(!roles().includes("compare"));
  assertSucceeded(resume());
});

const archivedVerification = (worktree: string, detail: unknown, dirs: string[]) => {
  const saved = launchRecord(worktree).invalidated_verification_dirs;
  assert.deepEqual(saved, dirs);
  for (const dir of saved) assert.ok(String(detail).includes(dir));
};

type HistoricalVerification = {
  history: { original: { dir: string }; correction?: { dir: string } };
  seal: string;
};

const assertHistory = (dir: string, before: HistoricalVerification) => {
  const record = JSON.parse(readFileSync(join(dir, ".git", "verification.json"), "utf8"));
  assert.deepEqual(record.history, before.history);
  assert.equal(record.seal, before.seal);
};

for (const action of ["publish", "ready", "published"] as const) {
  test("read-only checks preserve bytes and only " + action + " invalidates the old agreement", () => {
    const { start, resume, worktree, f } = setup({
      verify: [0, 1].map(n => ({ files: { "known.test.ts": passing }, reply: draft("v" + n, "known") })),
      compare: [comparison("c"), comparison("new")],
      reread: [{ ...IMPLEMENTED, change: false }],
      self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
      independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
    });
    assertSucceeded(start());
    rewriteLaunch(f, stored => ({ ...stored, no_publish: false }));
    fakeGh(f, { ...ISSUE_REPLY, title: "B" });
    const path = preparedAt(worktree)!.launchPath;
    const bytes = readFileSync(path);
    assertSucceeded(run(f, ["resume", worktree, "--inspect", "local"]));
    assert.deepEqual(readFileSync(path), bytes);
    assertStopped(run(f, ["resume", worktree, "--inspect", "publication"]), "requirements-changed");
    assert.deepEqual(readFileSync(path), bytes);
    const before = launchRecord(worktree).verification as HistoricalVerification;
    const stop = assertStopped(run(f, { action, worktree, bodyDigest: "unused" }), "requirements-changed");
    archivedVerification(worktree, stop.detail, [before.history.original.dir]);
    assertHistory(before.history.original.dir, before);
    assert.equal(launchRecord(worktree).agreement_generation, 1);
    rewriteLaunch(f, stored => ({ ...stored, no_publish: true }));
    fakeGh(f, ISSUE_REPLY);
    assertSucceeded(resume());
    const record = launchRecord(worktree);
    assert.deepEqual(record.invalidated_verification_dirs, [before.history.original.dir]);
    assert.equal((record.verification as {session_id: string}).session_id, "v1");
    assert.equal((record.reviews as {agreement_generation:number}[]).at(-1)?.agreement_generation, 1);
  });
}

test("drift preserves the rechecked conflict through implementation and a second invalidation", () => {
  const question = finding("question", "accept or reject input 7");
  const { f, start, resume, worktree } = setup({
    implement: [IMPLEMENTED, IMPLEMENTED],
    verify: [
      { reply: draft("v", "", [question]) },
      { reply: draft("v2", "", [question]) },
      { files: { "known.test.ts": passing }, reply: draft("new", "known") },
    ],
    compare: [comparison("c", question), comparison("c2"), comparison("fresh")],
  });
  assertStopped(start(), "verification-conflict");
  const dirs: string[] = [];
  const invalidate = () => {
    const before = launchRecord(worktree).verification as HistoricalVerification;
    dirs.push(before.history.original.dir);
    if (before.history.correction) dirs.push(before.history.correction.dir);
    fakeGh(f, { ...ISSUE_REPLY, title: "B" });
    archivedVerification(worktree, assertStopped(resume(), "requirements-changed").detail, dirs);
    return before;
  };
  const first = invalidate();
  assert.equal(dirs.length, 2);
  fakeGh(f, ISSUE_REPLY);
  assertSucceeded(resume());
  assert.equal((launchRecord(worktree).verification as { session_id: string }).session_id, "new");
  assert.deepEqual(launchRecord(worktree).invalidated_verification_dirs, dirs);
  const second = invalidate();
  assert.notEqual(first.history.original.dir, second.history.original.dir);
  assertHistory(dirs[0]!, first);
  assertHistory(dirs[2]!, second);
});

for (const legacy of [true, false]) {
  test("drift reports the directory of " + (legacy ? "legacy verification" : "a rejected draft"), () => {
    const { f, worktree, start, resume } = setup(legacy ? {} : {
      verify: [{ files: { "known.test.ts": passing }, reply: draft("invalid", "known", [{}]) }],
    });
    if (legacy) {
      assertSucceeded(start());
      legacyMatch(f);
    } else assertStopped(start(), "verification-failed");
    const before = launchRecord(worktree).verification as { dir: string; rejectedDrafts: { dir: string }[] };
    fakeGh(f, { ...ISSUE_REPLY, title: "B" });
    archivedVerification(worktree, assertStopped(resume(), "requirements-changed").detail,
      [legacy ? before.dir : before.rejectedDrafts[0]!.dir]);
  });
}

test("direct agreement after scoping preserves the original and corrected verification directories", () => {
  const change = finding("change", "change the limit");
  const { f, start, worktree } = setup({
    implement: [IMPLEMENTED, IMPLEMENTED],
    verify: [
      { reply: draft("v", "", [change]) },
      { reply: draft("v2", "", [change]) },
      { files: { "known.test.ts": passing }, reply: draft("new", "known") },
    ],
    compare: [comparison("c", change), comparison("c2"), comparison("fresh")],
  });
  assertStopped(start(), "verification-conflict", "scoping");
  const before = launchRecord(worktree).verification as HistoricalVerification;
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  const revised = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  assertSucceeded(run(f, (revised.next as { args: string[] }).args));
  assert.deepEqual(launchRecord(worktree).invalidated_verification_dirs, [before.history.original.dir, before.history.correction!.dir]);
  assertHistory(before.history.original.dir, before);
});

const boundary = 'import {test,expect} from "bun:test"; import {limit} from "./value"; test("limit",()=>expect(limit).toBe(10));';
const limitSource = "export const limit = 10; export const allowed = (n:number) => n <= limit;";
for (const mode of ["pass", "skip", "missing", "load", "duplicate"]) {
  test("joined copy requires the formerly unloaded limit case once: " + mode, () => {
    const path = "limit.test.ts";
    const testSource = boundary.replace('test("limit"', 'const check = globalThis.process.env.HIDE ? test.skip : test; check("limit"') + 'if (process.env.DUPLICATE) test("limit",()=>{});';
    const { start, resume, worktree, roles, f } = setup({
      verify: [{ files: { [path]: "wrong" }, reply: verified }, {
        files: { [path]: testSource },
        reply: { session_id: "v2", result: JSON.stringify({ expected: "limit is ten", findings: [], correctedCases: { [path]: ["limit"] } }) },
      }],
      compare: [comparison("c", finding("test", "limit", [path])), { reply: { session_id: "c2", result: JSON.stringify({
        reason: "new API", expectedFailures: { [path]: "value.ts lacks the agreed limit export" }, findings: [],
      }) } }],
      implement: [{ ...IMPLEMENTED, files: {
        "value.ts": mode === "load" ? "export const allowed = () => true;" : limitSource,
        "package.json": JSON.stringify({ name: "example", scripts: { "check:feedback": "bun test ./implementation.test.ts" } }),
      } }],
    }, true, "## 範囲\n\n- Add a named export limit to value.ts with numeric value 10.");
    assertStopped(start(), "verification-technical");
    const bun = join(f.bin, "bun");
    if (mode !== "pass" && mode !== "load") {
      const action = mode === "skip" ? "export HIDE=1" : mode === "missing" ? "set -- test ./implementation.test.ts \"$3\" \"$4\"" : "export DUPLICATE=1";
      writeFileSync(bun, readFileSync(bun, "utf8").replace("exec ", 'if [ -f .git/implementation.patch ] && [ "$2" = ./limit.test.ts ]; then ' + action + '; fi\nexec '));
    }
    const result = resume();
    if (mode === "pass") {
      assertSucceeded(result);
      const record = launchRecord(worktree);
      assert.equal((record.integration as {tree:string}).tree, git(worktree, "rev-parse", "HEAD^{tree}"));
      assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
    } else {
      assert.notEqual(result.status, 0);
      assert.ok(!roles().includes("self") && !roles().includes("independent"));
    }
  });
}

test("resume resolves competing edits in a copy and preserves both inputs exactly once", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0", () => {});\n';
  const { start, resume, f, roles, worktree, read } = setup({ implement: [{ ...IMPLEMENTED, files: { [path]: original } }] });
  const failure = assertStopped(start(), "test-conflict");
  const archive = join(String(failure.detail).split(": ")[0], ".git");
  assert.match(readFileSync(join(archive, "implementation.patch"), "utf8"), /branch/);
  assert.match(readFileSync(join(archive, "independent.patch"), "utf8"), /verify 0/);
  assert.equal(read(path), original);
  fakeRounds(f, { resolve: [{ files: { [path]: merged } }], ...CLEAN_REVIEWS });
  assertSucceeded(resume());
  assert.equal(read(path), merged);
  const record = launchRecord(worktree).integration as { files: { cases: {name:string}[] }[] };
  assert.deepEqual(record.files[0].cases.map(c => c.name).sort(), ["branch", "verify 0"]);
  assert.equal(roles().filter(r => r === "implement").length, 1);
});

test("shared setup can disable implementation checks while the project command succeeds", () => {
  const { start, roles, worktree } = setup({
    verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
    implement: [{ ...IMPLEMENTED, files: {
      "value.ts": limitSource,
      "setup.ts": 'import {test} from "bun:test"; export const check = test.skip;',
      "branch.test.ts": 'import { check } from "./setup"; check("branch",()=>{});',
    } }],
  }, true);
  assertStopped(start(), "verification-technical");
  assert.equal(spawnSync(process.execPath, ["test"], { cwd: worktree }).status, 0);
  assert.ok(!roles().includes("self") && !roles().includes("independent"));
});

test("joined execution cannot overwrite an implementation replaced during the run", () => {
  const { start, f, worktree, read, roles } = setup({
    verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
    implement: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
  }, true);
  const bun = join(f.bin, "bun");
  writeFileSync(bun, readFileSync(bun, "utf8").replace("exec ",
    'if [ "$2" = ./limit.test.ts ]; then echo replacement > "' + join(worktree, "value.ts") + '"; fi\nexec '));
  assertStopped(start(), "verification-technical");
  assert.equal(read("value.ts"), "replacement\n");
  assert.equal(existsSync(join(worktree, "limit.test.ts")), false);
  assert.ok(!roles().includes("self") && !roles().includes("independent"));
});

test("a joined assertion returns to implementation even without a project check command", () => {
  const { start, roles, worktree, read } = setup({
    verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
    implement: [{ ...IMPLEMENTED, files: { "value.ts": "export const limit = 9;" } }],
    continue: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
  });
  assertSucceeded(start());
  assert.equal(read("limit.test.ts"), boundary);
  const calls = roles().slice(0, 4);
  assert.equal(calls.filter(role => role === "implement").length, 1);
  assert.equal(calls.at(-1), "continue");
  assert.deepEqual(calls.filter(role => role !== "implement"), ["verify", "compare", "continue"]);
  assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  assert.equal(launchRecord(worktree).checks, undefined);
});

test("original branch cannot disappear from a resolution accepted by the mapper", () => {
  const { start, roles } = setup({
    implement: [{ ...IMPLEMENTED, files: { "result.test.ts": sampleTest("branch") } }],
    resolve: [{ files: { "result.test.ts": sampleTest("verify 0") } }],
  });
  assertStopped(start(), "verification-technical");
  assert.ok(!roles().includes("self"));
});

for (const mode of ["skip", "missing", "duplicate", "unchanged"]) {
  test("original existing case in another file with the same name: " + mode, () => {
    const { start, roles } = setup({
      implement: [{ ...IMPLEMENTED, files: { "helper.ts": 'export const mode = "' + mode + '";' } }],
    }, false, ISSUE_REPLY.body, {
      "helper.ts": 'export const mode = "base";',
      "existing & other_test.ts": `import {test} from "bun:test"; import {mode} from "./helper";
        test("always",()=>{});
        if(mode!=="missing") (mode==="skip"?test.skip:test)("verify 0",()=>{});
        if(mode==="duplicate") test("verify 0",()=>{});`,
    });
    if (mode === "unchanged") assertSucceeded(start());
    else {
      assertStopped(start(), "verification-technical");
      assert.ok(!roles().includes("independent"));
    }
  });
}

for (const disabled of [true, false]) {
  test("mapper must assess helper behavior from both original runs, disabled=" + disabled, () => {
    const { start, roles, f } = setup({
      verify: [{ files: { "limit.test.ts": 'import {test,expect} from "bun:test";import {check} from "./helper";import {limit} from "./value";test("limit",()=>{expect(typeof limit).toBe("number");check(limit);});' }, reply: verified }],
      implement: [{ ...IMPLEMENTED, files: disabled ? { "helper.ts": "export const check = () => {};" } : { "value.ts": "export const limit = 10;" } }],
    }, false, "limit must be 10", {
      "helper.ts": 'import {expect} from "bun:test";export const check = n => expect(n).toBe(10);',
      "value.ts": "export const limit = 9;",
    });
    if (disabled) {
      assertStopped(start(), "verification-conflict");
      assert.ok(!roles().includes("self"));
    } else assertSucceeded(start());
    const data = JSON.parse(readFileSync(join(f.logs, "mapping-input"), "utf8"));
    assert.equal(data.runs.independent[0].cases[0].failed, true);
    assert.equal(data.runs.joined[0].cases[0].failed, false);
    assert.match(data.implementation, disabled ? /helper.ts/ : /value.ts/);
  });
}

test("continue resumes integration without repeating work or resolving the same conflict", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const independent = boundary;
  const { start, resume, f, roles, worktree } = setup({
    verify: [{files:{[path]:independent}, reply:verified}],
    implement: [{...IMPLEMENTED,files:{[path]:original,"value.ts":"export const limit = 9;"}}],
    resolve: [{files:{[path]:independent + '\ntest("branch",()=>{});'}}],
    continue: [{...IMPLEMENTED,files:{"value.ts":limitSource}}],
  });
  writeFileSync(join(f.logs, "interrupt-mapping"), "continue");
  assertStopped(start(), "verification-failed");
  assert.ok(launchRecord(worktree).pending_turn);
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(roles().filter(r=>r==="continue").length, 1);
  assert.equal(launchRecord(worktree).pending_turn, undefined);
});

test("repair resumes its pending integration before the next review", () => {
  const { start, resume, f, roles, worktree } = setup({
    self: [REJECTED.self as Turn, {reply:judging("self-2",allStates("fixed"))}],
    independent: [REJECTED.independent as Turn, {reply:judging("ind-2",allStates("fixed"))}],
    repair: [REPAIRED],
  });
  writeFileSync(join(f.logs, "interrupt-mapping"), "repair");
  assertStopped(start(), "verification-failed");
  assert.ok(launchRecord(worktree).pending_turn);
  assertSucceeded(resume());
  assert.equal(roles().filter(r=>r==="repair").length, 1);
  assert.equal((launchRecord(worktree).repairs as unknown[]).length, 1);
  assert.equal(launchRecord(worktree).pending_turn, undefined);
});

test("a resolved copy survives interruption before mapping without requesting another solution", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0",()=>{});';
  const { start, resume, f, read } = setup({
    implement: [{...IMPLEMENTED,files:{[path]:original}}],
    resolve: [{files:{[path]:merged}}],
  });
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  assertStopped(start(), "verification-failed");
  assert.equal(read(path), original);
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

test("removing the required project command during repair cannot turn a join into check evidence", () => {
  const { start, roles, worktree } = setup({
    verify: [{acceptance:true,reply:verified}],
    continue: [{...IMPLEMENTED,files:{"value.ts":limitSource,"package.json":"{}"}}],
  }, true);
  assertStopped(start(), "check-unverified");
  assert.equal(launchRecord(worktree).checks, undefined);
  assert.ok(!roles().includes("independent"));
});

test("a replaced commit gets a standalone integration without rerunning implementation", () => {
  const { start, resume, worktree, roles } = setup({
    self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
    independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
  });
  assertSucceeded(start());
  const previous = launchRecord(worktree).integration;
  writeFileSync(join(worktree, "CHANGE.md"), "replacement\n");
  git(worktree, "commit", "--amend", "-am", "replacement");
  const result = assertSucceeded(resume());
  assert.equal((result.steps as {action:string}[])[0].action, "integrate");
  assert.notDeepEqual(launchRecord(worktree).integration, previous);
  assert.equal(roles().filter(r => r === "implement").length, 1);
});

test("JUnit file, suite and escaped case name distinguish otherwise identical observations", () => {
  const { start, worktree } = setup({}, false, ISSUE_REPLY.body, {
    "existing & other_test.ts": 'import {describe,test} from "bun:test";for(const suite of ["left","right"])describe(suite,()=>test("a & b\\nline",()=>{}));',
  });
  assertSucceeded(start());
  const record = launchRecord(worktree).integration as {files:{path:string;cases:{suite:string;name:string}[]}[]};
  const cases = record.files.find(f=>f.path==="existing & other_test.ts")!.cases;
  assert.deepEqual(cases.map(c=>[c.suite,c.name]), [["left","a & b\nline"],["right","a & b\nline"]]);
});

test("interruption just after applying the resolution does not apply it twice", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0",()=>{});';
  const { start, resume, f, worktree, read } = setup({
    implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
    resolve: [{ files: { [path]: merged } }],
  });
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  interceptGit(f, `if [ "$1" = apply ] && [ "$3" = - ] && [ "$PWD" = '${worktree}' ]; then '${real}' "$@" && exit 1; fi`);
  assertStopped(start(), "verification-failed");
  assert.equal(read(path), merged);
  assert.equal(launchRecord(worktree).integration, undefined);
  interceptGit(f, "");
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

const casesSource = `import {test, expect} from "bun:test";
test("one",()=>{
  expect(1).toBe(1);
});
test("two",()=>expect(2).toBe(1));
`;
const addedCase = 'test("three",()=>expect(3).toBe(3));\n';
const numbersPath = "numbers.test.ts";
const wrongTwo = { ...finding("test", "two must equal two", [numbersPath]), targets: [{ path: numbersPath, name: "two", id: editId(numbersPath,casesSource,"expect(2).toBe(1)") }] };
const fixedTwo = casesSource.replace("expect(2).toBe(1)", "expect(2).toBe(2)");

for (const mode of ["retry", "after", "omit", "expectation", "return"]) {
  test("correction protects other assertions: " + mode, async () => {
    const { start, worktree } = setup({ verify: [{ exit: 1 }] });
    assertStopped(start(), "verification-failed");
    let turn = 0;
    const coverage = mode === "retry" || mode === "return";
    const original = coverage ? fixedTwo : casesSource;
    const problem = await verify(preparedAt(worktree)!, ISSUE_REPLY.body, async (dir, prompt) => {
      const write = (source: string) => writeFileSync(join(dir, numbersPath), source);
      if (++turn === 1) {
        write(original);
        return verified;
      }
      if (turn === 2) return comparison("c", coverage ? finding("coverage", "three", [numbersPath]) : wrongTwo).reply;
      if (turn === 4) {
        assert.match(prompt, /"assertions":"1"/);
        assert.match(prompt, /"baseline"/);
        return comparison("c2").reply;
      }
      const valid = fixedTwo + (coverage ? addedCase : "");
      const invalid = valid.replace("  expect(1)", "  return;\n  expect(1)");
      const check = () => spawnSync("bun", [JSON.parse(prompt.split("\n").at(-1)!).check], { cwd: dir, encoding: "utf8" });
      if (mode === "retry") {
        write(valid.replace("expect(1)", "expect(0)"));
        const bad = check();
        assert.equal(bad.status, 1);
        assert.match(bad.stdout, /numbers.test.ts.*append.*expect\(0\)/s);
      }
      if (mode === "retry" || mode === "after") {
        write(valid);
        const good = check();
        assert.equal(good.status, 0, good.stdout + good.stderr);
        assert.match(good.stdout, /"assertions":"1"/);
      }
      write(mode === "retry" || mode === "expectation" ? valid : invalid);
      return draft("v2", "numbers");
    });
    if (mode === "retry" || mode === "expectation") {
      assert.equal(problem, null);
      assert.equal(turn, 4);
    } else {
      assert.match(String(problem?.detail), /Invalid correction scope.*numbers.test.ts.*return;/s);
      const history = (launchRecord(worktree).verification as {history: {original: {patch:string}; rejected:{patch:string}}}).history;
      assert.equal(history.original.patch.includes("return;"), false);
      assert.match(history.rejected.patch, /return;/);
      assert.equal(turn, 3);
    }
  });
}

test("a new case cannot make an existing passing case stop executing its assertion", async () => {
  const { start, worktree } = setup({ verify: [{ exit: 1 }] });
  assertStopped(start(), "verification-failed");
  const original = fixedTwo.replace('test("one"', 'let enabled = true;\ntest("one"').replace("  expect(1)", "  if (!enabled) return;\n  expect(1)");
  let turn = 0;
  const result = await verify(preparedAt(worktree)!, ISSUE_REPLY.body, async (dir, prompt) => {
    const path = join(dir, numbersPath);
    if (++turn === 1) {
      writeFileSync(path, original);
      return verified;
    }
    if (turn === 2) return comparison("c", finding("coverage", "three", [numbersPath])).reply;
    writeFileSync(path, original + "enabled = false;\n" + addedCase);
    const check = spawnSync("bun", [JSON.parse(prompt.split("\n").at(-1)!).check], { cwd: dir, encoding: "utf8" });
    assert.equal(check.status, 1);
    assert.match(check.stdout, /Changed unrelated case: .*"assertions":"1".*"assertions":"0"/);
    return draft("v2", "three");
  });
  assert.match(JSON.parse(result!.detail).technical, /Changed unrelated case: .*"one".*"assertions":"0"|"assertions":"0".*"one"/);
  assert.equal(turn, 3);
});

for (const mode of ["ordinary", "alone", "lost", "unhandled"]) {
  test("independent baseline calls the new API in describe: " + mode, () => {
    const path = "limit.test.ts";
    const ordinary = 'test("ordinary", () => expect(value.allowed(9)).toBe(true));';
    const source = `import {describe, test, expect} from "bun:test";
import * as value from "./value";
${mode === "alone" ? "" : mode === "lost" ? "if (!value.limit) " + ordinary : ordinary}
describe("new API", () => {
  const limit = value.limit();
  test("limit", () => expect(limit).toBe(10));
});`;
    const { start, roles, worktree } = setup({
      verify: [{ files: { [path]: source }, reply: verified }],
      implement: [{ ...IMPLEMENTED, files: {
        "value.ts": 'export const allowed = (n:number) => n <= 10;' +
          (mode === "unhandled" ? "" : "export const limit = () => 10;"),
      } }],
    }, true, "Add a limit function returning 10 to value.ts.");
    const result = start();
    if (mode === "lost" || mode === "unhandled") {
      const stopped = assertStopped(result, "verification-technical");
      assert.match(String(stopped.detail), mode === "lost" ? /Missing, duplicate or unexecuted original cases/ : /Unhandled error outside a testcase in limit.test.ts/);
      assert.ok(!roles().includes("self"));
      return;
    }
    assertSucceeded(result);
    const integration = launchRecord(worktree).integration as { files: { path: string; cases: { name: string }[] }[] };
    const names = integration.files.find(file => file.path === path)?.cases.map(item => item.name);
    assert.deepEqual(names?.sort(), mode === "alone" ? ["limit"] : ["limit", "ordinary"]);
    assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  });
}

test("joined execution preserves original cases when a new import blocked the entire file on base", () => {
  const path = "limit.test.ts";
  const source = 'import {test,expect} from "bun:test"; import {existsSync} from "node:fs"; if (!existsSync("implemented")) test("original",()=>expect(1).toBe(1));\n';
  const { start, resume, roles } = setup({
    verify: [
      { files: { [path]: source }, reply: verified },
      { files: { [path]: source + boundary.replace('import {test,expect} from "bun:test"; ', "") }, reply: draft("v2", "limit") },
    ],
    compare: [comparison("c", finding("coverage", "limit", [path])), { reply: { session_id: "c2", result: JSON.stringify({
      reason: "new API", expectedFailures: { [path]: "value.ts lacks the agreed limit export" }, findings: [],
    }) } }],
    implement: [{ ...IMPLEMENTED, files: { "value.ts": limitSource, implemented: "yes" } }],
  }, true, "Add a named export limit to value.ts with numeric value 10.");
  assertStopped(start(), "verification-technical");
  const problem = assertStopped(resume(), "verification-technical");
  assert.match(String(problem.detail), /Missing, duplicate or unexecuted original cases/);
  assert.ok(!roles().includes("self"));
});

for (const mode of ["delete", "rename", "skip", "drop", "swap", "noop", "failing noop", "merge", "alias", "lost suite", "keep"]) {
  test("deferred correction inventory " + mode, () => {
    const path = "combined.test.ts";
    const keep = 'import {test,describe,expect} from "bun:test"; test("keep",()=>expect(1).toBe(1));\n';
    const old = 'test("unsupported",()=>expect(0).toBe(0));';
    const extra = 'import {limit} from "./value"; test("limit",()=>expect(limit).toBe(10));';
    const remove = ["delete","rename","alias","lost suite"].includes(mode);
    const suite = mode === "lost suite" ? 'describe("other",()=>{if(!process.env.HIDE) test("unsupported",()=>expect(2).toBe(2));});\n' : "";
    const before = keep + suite + (remove ? old : "");
    const rename = mode === "rename" ? old.replace("unsupported","supported") : mode === "alias" ? old.replace("unsupported","keep") : "";
    const after = keep + suite + rename + "\n" + (mode === "skip" ? extra.replace('test("limit"', 'test.skip("limit"') : extra);
    const target = {path, name:"unsupported", suite:"", id:remove ? editId(path,before,rename ? '"unsupported"' : old) : undefined, replacement: mode === "alias" ? {name:"keep", suite:""} : rename ? {name:"supported", suite:""} : null};
    const noop = mode === "noop" || mode === "failing noop";
    const conflict = noop || ["drop","swap","merge"].includes(mode);
    const branch = 'test("branch",()=>expect(3).toBe(3));';
    const { start, resume, roles, f } = setup({
      verify: [{files:{[path]:before},reply:verified},{files:{[path]:after},reply:draft("v2","limit")}],
      compare: [comparison("c", finding("coverage","limit",[path]), ...(remove ? [{...finding("test","unsupported",[path]),targets:[target]}] : [])),
        {reply:{session_id:"c2",result:JSON.stringify({reason:"new API",expectedFailures:{[path]:"limit missing"},findings:[]})}}],
      implement:[{...IMPLEMENTED,files:{"value.ts":mode === "failing noop" ? limitSource.replace("10","9") : limitSource,...(conflict ? {[path]:keep + branch} : {})}}],
      resolve:[{files:{[path]:keep + branch + (mode === "merge" ? extra : mode === "swap" ? 'test("unrelated",()=>{});' : noop ? 'test("limit",()=>{});' : "")}}],
    },true,"Add a named export limit to value.ts with numeric value 10.");
    assertStopped(start(),"verification-technical");
    if (suite) {
      const bun = join(f.bin,"bun");
      writeFileSync(bun,readFileSync(bun,"utf8").replace("exec ", 'if [ -f .git/implementation.patch ]; then export HIDE=1; fi\nexec '));
    }
    const result = resume();
    if (mode === "alias") {
      assert.match(String(assertStopped(result,"verification-failed").detail), /Duplicate correction destination.*keep/s);
      assert.ok(!roles().some(role => ["self", "independent", "continue"].includes(role)));
    } else if (["delete","rename","keep","merge"].includes(mode)) assertSucceeded(result);
    else {
      const stop = assertStopped(result,"verification-technical");
      assert.match(String(stop.detail), suite ? /other.*unsupported/s : /limit/);
      assert.ok(!roles().includes("self"));
    }
  });
}

for (const mode of ["absent","empty","path","ambiguous","duplicate","overlap","title","shared"]) {
  test("validate correction targets before spending a turn " + mode, async () => {
    const {start,worktree} = setup({verify:[{exit:1}]});
    assertStopped(start(),"verification-failed");
    const path = numbersPath;
    const original = 'import {test,expect} from "bun:test"; const n=1; test("a",()=>expect(n).toBe(2));test("b",()=>expect(n).toBe(2));';
    const target = {path,name:"a",id:editId(path,original,"const n=1;")};
    const targets = {absent:undefined,empty:[],path:[{...target,path:"other.test.ts"}],ambiguous:[{...target,id:"unknown"}],
      title:[{...target,replacement:{name:"renamed"}}],duplicate:[target,target],overlap:[target,{...target,id:editId(path,original,"n=1")}],shared:[target,{...target,name:"b"}]}[mode];
    let count = 0;
    const problem = await verify(preparedAt(worktree)!, ISSUE_REPLY.body, async dir => {
      if (++count === 1) {writeFileSync(join(dir,path),original);return verified;}
      if (count === 2) return comparison("c",{...finding("test","both",[path]),targets}).reply;
      if (count === 3) {writeFileSync(join(dir,path),original.replace("n=1","n=2"));return draft("v2","both");}
      return comparison("c2").reply;
    });
    if (mode === "shared") assert.equal(problem,null);
    else {
      assert.equal(count,2);
      assert.equal((launchRecord(worktree).verification as {history:{phase:string}}).history.phase,"draft");
      assert.match(String(problem?.detail),/target/i);
    }
  });
}

test("terminal correction evidence survives resume beside an expected regression", () => {
  const original = fixedTwo.replace('test("one"', 'let enabled=true; test("one"').replace("  expect(1)", "  if (!enabled) return;\n  expect(1)");
  const {start,resume,roles,worktree} = setup({
    verify:[{files:{[numbersPath]:original},reply:verified},{files:{[numbersPath]:original+'enabled=false;\n'+addedCase.replace("toBe(3)","toBe(4)")},reply:draft("v2","three")}],
    compare:[comparison("c",finding("coverage","three",[numbersPath]))],
  });
  const first = assertStopped(start(),"verification-failed");
  const history = (launchRecord(worktree).verification as {history:{phase:string;dir:string;baseline:unknown[]}}).history;
  assert.equal(history.phase,"correction-failed");
  assert.equal(history.baseline.length,1);
  const copies = () => readdirSync(join(history.dir,".git")).filter(name => name.startsWith("verification-"));
  const previous = copies();
  assert.equal(assertStopped(resume(),"verification-failed").detail,first.detail);
  assert.deepEqual(copies(),previous);
  assert.deepEqual(roles().filter(role => role !== "implement"),["verify","compare","verify"]);
});

const dispatchLine = "const prompt = dispatch(f, simpler);";
const rolesLine = 'assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);';
const neighbor = "assert.ok(!prompt.includes(improvement.action));";

for (const [line, count] of [[dispatchLine, 3], [rolesLine, 7]] as const) {
  for (const mode of ["correct", "swap", "delete neighbor", "append", "stale", "wrong case"]) {
    test("fixed correction sites " + count + " " + mode, async () => {
      const { start, worktree } = setup({ verify: [{ exit: 1 }] });
      assertStopped(start(), "verification-failed");
      const path = "repeated.test.ts";
      const header = `import {test} from "bun:test";
import assert from "node:assert/strict";
const f={}, simpler="wrong", improvement={action:"bad"}, dispatch=(_,x)=>x;
const roles=()=>["verify","compare","verify","compare"];
`;
      const cases = Array.from({length:count}, (_,i) =>
        `test("例 ${i}",()=>{ ${line === rolesLine ? 'const prompt="ok"; ' : ""}${line} ${neighbor} });\n`);
      const index = mode === "swap" ? 0 : 1;
      const original = header + cases.join("");
      let turn = 0;
      const problem = await verify(preparedAt(worktree)!, ISSUE_REPLY.body, async (dir, prompt) => {
        const write = () => writeFileSync(join(dir,path), header + cases.join(""));
        if (++turn === 1) { write(); return verified; }
        const {check} = JSON.parse(prompt.split("\n").at(-1)!);
        if (turn === 2) {
          const run = (...args:string[]) => spawnSync("bun",[check,...args],{cwd:dir,encoding:"utf8"});
          const list = run("sites",path);
          assert.equal(list.status,0,list.stderr);
          const sites = JSON.parse(list.stdout).filter((s:{text:string})=>s.text===line);
          assert.equal(sites.length,count);
          const report = (id:string) => comparison("c",{...finding("test","example",[path]), targets:[{path,name:"例 1",id}]}).reply;
          for (const id of ["unknown", sites[0].id]) {
            const bad = run("compare",report(id).result);
            assert.equal(bad.status,1);
            assert.match(bad.stdout,/repeated.test.ts.*例 1.*(unknown|mismatch)/i);
          }
          const reply = report(sites[1].id);
          assert.equal(run("compare",reply.result).status,0);
          return mode === "stale" ? report(editId(path,original + "\n",line)) : mode === "wrong case" ? report(sites[0].id) : reply;
        }
        if (turn === 4) return comparison("again").reply;
        cases[index] = cases[index].replace(line,line === rolesLine ? line.replace("roles()", "roles().slice()") : line.replace("simpler", '"ok"'));
        if (mode === "delete neighbor") cases[1] = cases[1].replace(neighbor,"");
        if (mode === "append") cases.push("void 0;\n");
        write();
        return draft("v2","fixed");
      });
      if (mode === "correct") { assert.equal(problem,null); assert.equal(turn,4); }
      else if (mode === "stale" || mode === "wrong case") { assert.equal(turn,2); assert.match(String(problem?.detail),/target/i); }
      else {
        assert.equal(turn,3);
        assert.match(String(problem?.detail),/Invalid correction scope/);
        const history = (launchRecord(worktree).verification as {history:{original:{patch:string};rejected:{patch:string}}}).history;
        assert.ok(history.original.patch.includes(original.split("\n")[3]));
        assert.ok(history.rejected.patch.includes(cases[index].trim()));
      }
    });
  }
}

for (const mode of ["shared", "disabled", "duplicate", "overlap"]) {
  test("dynamic cases share one correction site: " + mode, async () => {
    const { start, worktree } = setup({verify:[{exit:1}]});
    assertStopped(start(),"verification-failed");
    const path = "loop.test.ts";
    const original = `import {test,expect} from "bun:test";
const threshold = 1;
for (const n of [1,2]) test("item " + n, () => {
  if (threshold === 3 && n === 2) return;
  expect(threshold).toBeGreaterThan(0);
});
`;
    const first = {path, name:"item 1", id:editId(path,original,"const threshold = 1;")};
    const second = {...first, name:"item 2"};
    const targets = [first, mode === "duplicate" ? first : mode === "overlap" ?
      {...second,id:editId(path,original,"threshold = 1")} : second];
    let turn = 0;
    const result = await verify(preparedAt(worktree)!, ISSUE_REPLY.body, async (dir,prompt) => {
      if (++turn === 1) {
        writeFileSync(join(dir,path),original);
        return verified;
      }
      const {check} = JSON.parse(prompt.split("\n").at(-1)!);
      if (turn === 2) {
        const reply = comparison("c",{...finding("test","both",[path]),targets}).reply;
        const preflight = spawnSync("bun",[check,"compare"],{cwd:dir, input:reply.result, encoding:"utf8"});
        if (mode === "duplicate" || mode === "overlap") {
          assert.equal(preflight.status,1);
          assert.ok(preflight.stdout.includes(mode));
        } else assert.equal(preflight.status,0,preflight.stdout);
        return reply;
      }
      if (turn === 4) return comparison("again").reply;
      writeFileSync(join(dir,path),original.replace("= 1;",mode === "disabled" ? "= 3;" : "= 2;"));
      if (mode === "disabled") {
        const preflight = spawnSync("bun",[check],{cwd:dir,encoding:"utf8"});
        assert.equal(preflight.status,1);
        assert.match(preflight.stdout,/Missing replacement: .*item 2/);
      }
      return draft("v2","updated threshold");
    });
    if (mode === "shared") {
      assert.equal(result,null);
      assert.equal(turn,4);
    } else {
      assert.equal(turn,mode === "disabled" ? 3 : 2);
      assert.ok(result?.detail.includes(mode === "disabled" ? "item 2" : mode),result?.detail);
    }
  });
}

const oneCase = 'test("one",()=>{expect(1).toBe(2);});';
const renamedCase = 'test("two",()=>{expect(1).toBe(1);});';
const one = { path: numbersPath, name: "one" };
const renameOne = { ...one, id: editId(numbersPath, oneCase, '"one"'), replacement: { name: "two" } };
const fixOne = { ...one, id: editId(numbersPath, oneCase, "expect(1).toBe(2)") };

for (const mode of ["expression first", "title first", "conflict"]) {
  test("combined correction " + mode, async () => {
    const { start, worktree } = setup({ verify: [{ exit: 1 }] });
    assertStopped(start(), "verification-failed");
    const targets = mode === "conflict" ? [renameOne, { ...renameOne, replacement: { name: "three" } }] :
      mode === "title first" ? [renameOne, fixOne] : [fixOne, renameOne];
    const objection = { ...finding("test", "fix and rename", [numbersPath]), targets };
    let turn = 0;
    const result = await verify(preparedAt(worktree)!, ISSUE_REPLY.body, async (dir, prompt) => {
      if (++turn === 1) {
        writeFileSync(join(dir, numbersPath), oneCase);
        return verified;
      }
      if (turn === 2) {
        const reply = comparison("c", objection).reply;
        const { check } = JSON.parse(prompt.split("\n").at(-1)!);
        const checkResult = spawnSync("bun", [check, "compare"], { cwd: dir, input: reply.result, encoding: "utf8" });
        if (mode === "conflict") {
          assert.equal(checkResult.status, 1);
          assert.match(checkResult.stdout, /conflicting destinations/);
        } else assert.equal(checkResult.status, 0, checkResult.stdout);
        return reply;
      }
      if (turn === 4) return comparison("again").reply;
      writeFileSync(join(dir, numbersPath), renamedCase);
      return draft("v2", "renamed and fixed");
    });
    if (mode === "conflict") {
      assert.equal(turn, 2);
      assert.match(String(result?.detail), /conflicting destinations/);
      return;
    }
    assert.equal(result, null);
    assert.equal(turn, 4);
    const { history } = launchRecord(worktree).verification as { history: unknown };
    const renamed = { name: "two", failed: false, skipped: false };
    assert.match(String(deferredInventory(history, [{ path: numbersPath, cases: [renamed] }]).issue), /Missing replacement/);
    const inventory = deferredInventory(history, [{ path: numbersPath, cases: [{ ...renamed, assertions: "1" }] }]);
    assert.equal(inventory.issue, undefined);
    assert.deepEqual(inventory.changes.map(change => change.destination?.name), ["two"]);
  });
}

test("escaped correction identities match Bun names and reject other cases", () => {
  const suite = 'suite "quoted"';
  const name = 'says "hi"';
  const original = `import { describe, test, expect } from "bun:test";
  describe(${JSON.stringify(suite)},()=>{
    test(${JSON.stringify(name)},()=>expect(1).toBe(1));
    test('it\\'s \\x41\\u{1F600} ' + 2,()=>expect(2).toBe(2));
  });
  describe(${JSON.stringify(suite)} + 3,()=>test("other",()=>expect(3).toBe(3)));`;
  const { repo } = fixture();
  writeFileSync(join(repo, numbersPath), original);
  const run = spawnSync("bun", ["test", numbersPath, "--reporter=junit", "--reporter-outfile=cases.xml"], { cwd: repo, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const cases = junitReport(readFileSync(join(repo, "cases.xml"), "utf8"), numbersPath).cases;
  assert.deepEqual(cases.map(item => [item.suite, item.name]), [[suite, name], [suite, "it's A😀 2"], [suite + 3, "other"]]);
  const targets = cases.map(({ suite, name }, index) => ({
    path: numbersPath, suite, name, id: editId(numbersPath, original, `expect(${index + 1}).toBe(${index + 1})`),
  }));
  const [first, second, third] = targets;
  const ranges = rangesOf(numbersPath, original, targets);
  assert.ok(Array.isArray(ranges) && ranges.length === 3, JSON.stringify(ranges));
  for (const target of [{ ...first, suite: "other" }, { ...first, name: second.name }, { ...second, name }, { ...third, suite: "other" }]) {
    assert.match(JSON.stringify(rangesOf(numbersPath, original, [target])), /case or operation mismatch/);
  }
});

for (const mode of ["first failure", "failing expect", "assert both", "assert one", "assert kept", "assert strict both", "assert strict one", "assert property", "assert require", "assert callable", "throw expect", "throw assert", "loop table", "each table"]) {
  test("correction execution evidence " + mode, async () => {
    const { start, worktree } = setup({ verify: [{ exit: 1 }] }, false, ISSUE_REPLY.body, {
      "value.ts": 'export const allowed = (n:number) => n < 10; export const parse=(s:string)=>{if(!s)throw Error("empty");return Number(s)};',
    });
    assertStopped(start(), "verification-failed");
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
      if (turn === 4) return { session_id: "again", result: JSON.stringify({ reason: "checked", findings: [],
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
        { reply: { session_id: "c2", result: JSON.stringify({ reason: "empty", findings: [],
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
        reason: "base lacks limit", findings: [], expectedFailure: "boundary fails",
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
  const { start, worktree } = setup({ verify: [{ exit: 1 }] }, false, ISSUE_REPLY.body, { "value.ts": "export const allowed=(n:number)=>n<10;" });
  assertStopped(start(), "verification-failed");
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

for (const style of ["expect", "strict", "require"]) {
  const imports = style === "expect" ? "" : style === "strict" ? 'import {strict as assert} from "node:assert";' : 'const assert=require("node:assert");';
  const equal = (input: string, wanted: string) => style === "expect" ? `expect(${input}).toBe(${wanted})` : `assert.equal(${input},${wanted})`;
  for (const mode of ["target", "partial target", "partial kept", "partial conflict", "partial conflict returns", "repair returns", "base failure", "partial addition", "product throws", "product removed"]) {
    if (style === "require" && !["base failure", "partial addition", "product throws"].includes(mode)) continue;
    test("joined assertion reachability " + mode + " " + style, () => {
      const path = "cross.test.ts";
      const partial = mode.startsWith("partial") || mode === "product removed";
      const repair = ["target", "partial target", "partial kept", "repair returns"].includes(mode);
      const addition = mode === "partial addition" || mode === "partial kept";
      const boundary = addition || mode === "base failure";
      const conflict = mode.startsWith("partial conflict");
      const branch = 'test("branch",()=>expect(1).toBe(1));';
      const skipped = ["partial conflict returns", "base failure", "partial addition", "product throws", "repair returns"].includes(mode);
      const base = 'import invariant from "node:assert"; export const allowed=(n:number)=>{' +
        (mode === "product removed" ? "invariant(n);" : "") + 'return n<10;}; export const parse=(s:string)=>{' +
        (mode === "product throws" ? 'invariant(s);' : 'if(!s)throw Error("empty");') + 'return Number(s)};';
      const fixed = `export const allowed=(n:number)=>n<=${skipped ? 11 : 10}; export const limit=()=>10; export const parse=Number;`;
      const broken = mode === "partial kept" ? fixed.replace("n<=10", 'n===9 ? (()=>{throw Error("bug")})() : n<=10') :
        fixed.replace("n<=11", "n<=10").replace("parse=Number", 'parse=()=>{throw Error("empty")}');
      const before = boundary ? equal("value.allowed(10)", "false") : equal('value.parse("1")', "2");
      const after = boundary ? equal("value.allowed(10)", "true") : equal('value.parse("")', "0");
      const header = `import {test,describe,expect} from "bun:test"; import * as value from "./value";${imports}
test("ordinary",()=>${equal("value.allowed(9)", "true")});\n`;
      const check = (expr: string) => `test("target",()=>{if(value.allowed(11))return;${expr};});\n`;
      const original = header + (addition ? "" : check(before));
      const corrected = header + check(after) + (partial ? `describe("new",()=>{const limit=value.limit();test("limit",()=>${equal("limit", "10")});});` : "");
      const findings = [
        ...addition ? [] : [{ ...finding("test", "target", [path]), targets: [{ path, name: "target", id: editId(path, original, before) }] }],
        ...partial ? [finding("coverage", "limit", [path])] : [],
      ];
      const { start, resume, roles } = setup({
        verify: [{ files: { [path]: original }, reply: verified }, { files: { [path]: corrected }, reply: draft("v2", "corrected") }],
        compare: [comparison("c", ...findings), { reply: { session_id: "c2", result: JSON.stringify({
          reason: "base", findings: [], expectedFailures: { [path]: "base lacks agreed behavior" },
        }) } }],
        implement: [{ ...IMPLEMENTED, files: { "value.ts": repair ? broken : fixed,
          ...(conflict && { [path]: 'import {test,expect} from "bun:test";' + branch }) } }],
        ...(conflict && { resolve: [{ files: { [path]: corrected + "\n" + branch } }] }),
        continue: [{ ...IMPLEMENTED, files: { "value.ts": fixed } }],
      }, true, ISSUE_REPLY.body, { "value.ts": base });
      let result = start();
      if (partial) {
        assertStopped(result, "verification-technical");
        result = resume();
      }
      if (skipped) {
        assert.match(String(assertStopped(result, "verification-technical").detail), /Missing, duplicate or unexecuted/);
        assert.ok(!roles().includes("self"));
      } else {
        assertSucceeded(result);
        assert.ok(roles().includes("self"));
      }
      assert.equal(roles().filter(role => role === "continue").length, repair ? 1 : 0);
    });
  }
}

for (const kind of ["expect", "assert"]) for (const repair of [false, true]) for (const empty of [false, true]) {
  test("joined loop counts " + kind + (repair ? " after repair" : " from base") + (empty ? " disappear" : " decrease"), () => {
    const path = "list.test.ts";
    const broken = "export const list=()=>[1,2,2];";
    const fixed = "export const list=()=>[1,2];";
    const check = kind === "assert" ? "assert.ok(x>0); assert.equal(value.list().length,2);" :
      "expect(x>0).toBe(true); expect(value.list().length).toBe(2);";
    const source = `import {test,expect} from "bun:test"; import assert from "node:assert"; import * as value from "./value";
test("list",()=>{ ${empty ? "if(value.list().length===2)return;" : ""} for(const x of value.list()) ${check} });`;
    const { start, roles, f } = setup({
      verify: [{ files: { [path]: source }, reply: verified }],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": repair ? broken : fixed } }],
      continue: [{ ...IMPLEMENTED, files: { "value.ts": fixed } }],
    }, false, "list returns one and two once each", { "value.ts": repair ? fixed : broken });
    const result = start();
    if (empty) {
      assertStopped(result, "verification-technical");
      assert.ok(!roles().includes("self"));
    } else {
      assertSucceeded(result);
      const data = JSON.parse(readFileSync(join(f.logs, "mapping-input"), "utf8"));
      assert.ok(data.runs.reductions.some((r: Record<string, unknown>) => r.path === path && r.name === "list" &&
        r.source === (repair ? "previous" : "independent") && r.kind === kind && r.before === 4 && r.after === 3));
      const diff = repair ? data.repairDiff : data.implementation;
      assert.ok(diff.includes("-" + broken) && diff.includes("+" + fixed));
      assert.ok(roles().includes("self"));
    }
    assert.equal(roles().filter(role => role === "continue").length, repair ? 1 : 0);
  });
}

for (const verdict of ["uncertain", "weakened", "missing evidence"]) {
  test("joined loop reduction rejects " + verdict, () => {
    const path = "loop.test.ts";
    const source = 'import {test,expect} from "bun:test";import {stop} from "./value";test("guard",()=>{expect(1).toBe(1);if(stop)return;expect(2).toBe(2)});';
    const { start, f, roles } = setup({
      verify: [{ files: { [path]: source }, reply: verified }],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": "export const stop=true;" } }],
    }, false, ISSUE_REPLY.body, { "value.ts": "export const stop=false;" });
    writeFileSync(join(f.logs, "reduction-review"), verdict);
    assertStopped(start(), "verification-conflict");
    assert.ok(!roles().includes("self"));
    const data = JSON.parse(readFileSync(join(f.logs, "mapping-input"), "utf8"));
    assert.equal(data.runs.reductions[0].name, "guard");
    assert.equal(data.runs.reductions[0].before, 2);
    assert.equal(data.runs.reductions[0].after, 1);
  });
}

for (const earlyReturn of [false, true]) {
  test("assert.fail sentinel " + (earlyReturn ? "does not excuse a missing assert.ok" : "is unreachable on expected throw"), () => {
    const source = `import {test,expect} from "bun:test"; import assert from "node:assert"; import {run} from "./value";
test("negative",()=>{
  try { run(-1); assert.fail("must throw"); }
  catch (e) {
    ${earlyReturn ? "expect(e).toBeInstanceOf(Error); if(e.message==='negative')return; assert.ok(e.message==='negative');" :
      'expect(e.message).toBe("negative");'}
  }
});`;
    const { start, roles, f } = setup({
      verify: [{ files: { "negative.test.ts": source }, reply: verified }],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": 'export function run(n:number){if(n<0)throw Error("negative");return n;}' } }],
    }, false, "run rejects negative numbers with Error('negative')", { "value.ts": "export const run=(n:number)=>n;" });
    const result = start();
    if (earlyReturn) {
      assertStopped(result, "verification-technical");
      assert.ok(!roles().includes("self"));
    } else {
      assertSucceeded(result);
      const { runs } = JSON.parse(readFileSync(join(f.logs, "mapping-input"), "utf8"));
      assert.equal(runs.independent[0].cases[0].failed, true);
      assert.equal(runs.independent[0].cases[0].nodeAssertions, 0);
      assert.equal(runs.joined[0].cases[0].assertions, "1");
      assert.ok(roles().includes("self"));
    }
  });
}
