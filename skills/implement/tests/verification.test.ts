/// <reference types="node" />
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { investigationMarker } from "../../_lib/issue.ts";
import { assertStopped, assertSucceeded, CLEAN_REVIEWS, commitToBase, fakeGh, fakeRounds, fixture, git, IMPLEMENTED, ISSUE_REPLY, launchRecord, rewriteLaunch, roundCalls, run, type Script, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";

useLaunchFixture();

const setup = (script: Script, check = false) => {
  const f = fixture();
  const { title, body } = ISSUE_REPLY;
  fakeGh(f, { ...ISSUE_REPLY, comments: [{ body: investigationMarker(title, body) + "\nwrong hypothesis" }] });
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
  fakeRounds(f, { ...CLEAN_REVIEWS, implement: [IMPLEMENTED], ...script });
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  const worktree = worktreeOf(f);
  const start = () => run(f, (plan.next as { args: string[] }).args);
  const resume = () => run(f, ["resume", worktree]);
  const roles = () => roundCalls(f).map(call => call.role);
  const read = (name: string) => readFileSync(join(worktree, name), "utf8");
  return { f, plan, worktree, start, resume, roles, read };
};

const verified = { session_id: "v", result: JSON.stringify({ expected: "allow ten" }) };

test("verification keeps hypotheses and concrete tests out of the expected-result comparison and survives implementation failure", () => {
  const { f, plan, worktree, start, resume, roles, read } = setup({ implement: [{ exit: 1, change: true }, IMPLEMENTED] });
  assertStopped(start(), "child-failed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  const prompt = (role: string) => readFileSync(join(f.logs, role + "-0-stdin"), "utf8");
  assert.deepEqual(JSON.parse(prompt("verify").split("\n").at(-1)!), plan.verification);
  assert.deepEqual(JSON.parse(prompt("compare").split("\n").at(-1)!), { body: ISSUE_REPLY.body, expected: "observable outcome" });
  assert.match(prompt("implement"), /wrong hypothesis/);
  assertSucceeded(resume());
  assert.match(String((launchRecord(worktree).test_comparison as { skipped: string }).skipped), /No separate changed tests/);
  assert.equal(read("result.test.ts"), "verify 0\n");
  assert.equal(git(worktree, "status", "--porcelain"), "");
  assert.deepEqual(roles().slice(0, 4), ["verify", "compare", "implement", "implement"]);
  assert.deepEqual(roles().slice(4).sort(), ["independent", "self"]);
});

test("verification failure can retry from base and disagreement returns to scoping before implementation", () => {
  const { start, resume, roles } = setup({ verify: [{ exit: 1, acceptance: true }, { acceptance: true, reply: verified }], compare: [{ reply: { session_id: "other", result: "CONFLICT boundary" } }] });
  assertStopped(start(), "verification-failed");
  assertStopped(resume(), "verification-conflict", "scoping");
  assert.deepEqual(roles(), ["verify", "verify", "compare"]);
});

test("verification identifies the failed hunk and excludes applicable files", () => {
  const path = "implementation.test.ts";
  const { start, read } = setup({
    verify: [{ files: { [path]: "void 1;", "other.test.ts": "void 2;" }, reply: verified }],
    implement: [{ ...IMPLEMENTED, files: { [path]: "void 3;" } }],
  }, true);
  const out = assertStopped(start(), "test-conflict");
  assert.deepEqual(out.diagnostic, { conflicts: [{ path, line: 1 }] });
  assert.equal(read(path), "void 3;");
});

test("verification conflict preserves both edits without partial application", () => {
  const { start, resume, worktree, read, roles } = setup({ implement: [{ ...IMPLEMENTED, files: { "result.test.ts": "implement 0\n" } }] });
  const conflict = assertStopped(start(), "test-conflict");
  assert.deepEqual(conflict.diagnostic, { conflicts: [{ path: "result.test.ts", line: null }] });
  assert.equal(read("result.test.ts"), "implement 0\n");
  const record = launchRecord(worktree).verification as { dir: string };
  assert.equal(readFileSync(join(record.dir, "result.test.ts"), "utf8"), "verify 0\n");
  writeFileSync(join(worktree, "branch.test.ts"), read("result.test.ts"));
  writeFileSync(join(worktree, "result.test.ts"), "verify 0\n");
  assertSucceeded(resume());
  assert.equal(read("result.test.ts"), "verify 0\n");
  assert.deepEqual(roles().slice(0, 3), ["verify", "compare", "implement"]);
  assert.deepEqual(roles().slice(3).sort(), ["independent", "self"]);
});

test("verification rejects Issue drift after implementation without committing either side", () => {
  const issue = { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" };
  const { f, start, resume, worktree, read, roles } = setup({ implement: [{ ...IMPLEMENTED, issue }] });
  assertStopped(start(), "requirements-changed");
  assertStopped(resume(), "requirements-changed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  assert.equal(git(worktree, "rev-parse", "HEAD"), launchRecord(worktree).base);
  assert.deepEqual(roles(), ["verify", "compare", "implement"]);
  fakeRounds(f, {
    verify: [{}, { files: { "result.spec.ts": "verify 1\n" }, reply: verified }],
    compare: [{}, { reply: { session_id: "comparison", result: "MATCH" } }],
    implement: [{}, IMPLEMENTED], reread: [IMPLEMENTED], ...CLEAN_REVIEWS,
  });
  const revised = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  assertSucceeded(run(f, (revised.next as { args: string[] }).args));
  assert.equal(read("result.spec.ts"), "verify 1\n");
  assert.equal((launchRecord(worktree).verification as { issue_digest: string }).issue_digest, revised.issue_digest);
});

test("verification catches a missed boundary before either review, then checks the integrated fix", () => {
  const { start, worktree, roles, f } = setup({ verify: [{ acceptance: true, reply: verified }], continue: [{ exit: 1 }] }, true);
  assertStopped(start(), "child-failed");
  const testAt = (file: string) => spawnSync(process.execPath, ["test", file], { cwd: worktree }).status;
  assert.equal(testAt("implementation.test.ts"), 0);
  assert.equal(testAt("acceptance.test.ts"), 1);
  assert.deepEqual(roles(), ["verify", "compare", "implement", "continue"]);
  writeFileSync(join(worktree, "value.ts"), "export const allowed = (n:number) => n <= 10;");
  fakeRounds(f, { continue: [{}, IMPLEMENTED], ...CLEAN_REVIEWS });
  assertSucceeded(run(f, ["resume", worktree]));
  assert.deepEqual((launchRecord(worktree).checks as { outcome: string }[]).map(row => row.outcome), ["failed", "passed"]);
  assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  writeFileSync(join(worktree, "package.json"), "{}");
  git(worktree, "commit", "-am", "remove check", "--amend");
  assertStopped(run(f, ["resume", worktree, "--recover", "review"]), "check-unverified");
  assert.equal(roles().length, 7);
});

test("mixed verification stops before applying any file and retries only verification from base", () => {
  const files = { "accepted.test.ts": "test", "product.ts": "wrong", "README.md": "wrong" };
  const { start, worktree, read, roles, f } = setup({
    verify: [{ files, reply: verified }, { files: { "accepted.test.ts": "clean" }, reply: verified }],
    compare: [0, 1].map(() => ({ reply: { session_id: "other", result: "MATCH" } })),
    implement: [{ ...IMPLEMENTED, files: { "implementation.ts": "kept" } }],
  });
  const stopped = assertStopped(start(), "verification-non-test", "resume");
  for (const path of ["product.ts", "README.md"]) assert.ok(String(stopped.detail).includes(path));
  const instruction = readFileSync(join(f.logs, "implement-0-stdin"), "utf8");
  assert.match(instruction, /Reserved paths .*\["accepted\.test\.ts"\]/);
  assert.equal(read("implementation.ts"), "kept");
  assert.equal(read("README.md"), "readme\n");
  for (const path of ["product.ts", "accepted.test.ts"]) assert.equal(existsSync(join(worktree, path)), false);
  const { dir } = launchRecord(worktree).verification as { dir: string };
  assert.ok(String(stopped.detail).includes(dir));
  for (const [path, text] of Object.entries(files)) assert.equal(readFileSync(join(dir, path), "utf8"), text);
  assertSucceeded(run(f, (stopped.next as { args: string[] }).args));
  assert.equal(read("accepted.test.ts"), "clean");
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
    verify: [{ files: { "first.test.ts": "original" }, reply: verified },
      { files: { "second.spec.ts": "new", "source.ts": "invalid" }, reply: verified }],
    compare: [0, 1].map(() => ({ reply: { session_id: "other", result: "MATCH" } })),
    reread: [{ ...IMPLEMENTED, files: { "feature.ts": "revised" } }],
  });
  assertSucceeded(start());
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  const revised = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  const stopped = assertStopped(run(f, (revised.next as { args: string[] }).args), "verification-non-test", "resume");
  assert.match(String(stopped.detail), /source.ts/);
  assert.equal(read("first.test.ts"), "original");
  assert.equal(read("feature.ts"), "revised");
  for (const path of ["source.ts", "second.spec.ts"]) assert.equal(existsSync(join(worktree, path)), false);
});
