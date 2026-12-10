/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  baseOf,
  BOTH_OPEN,
  commitToBase,
  continueWork,
  EDIT_FILE,
  fakeClaude,
  fakeContinuer,
  fakeRepairer,
  fakeReviewer,
  fakeRounds,
  FEATURE_TITLE,
  type Fixture,
  fixture,
  git,
  implemented,
  IMPLEMENTED,
  ISSUE,
  launchRecord,
  outputOf,
  prepare,
  REJECTED,
  repair,
  REPAIR_REPLY,
  review,
  roundCalls,
  run,
  runLaunch,
  SESSION_CHANGE,
  SESSION_REPLY,
  shaped,
  type Turn,
  worktreeOf,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

const MANIFEST = `${JSON.stringify({ name: "target", private: true, scripts: { "check:feedback": "echo checked" } })}\n`;

const INSTALL = { npm: "ci", bun: "install" };

const fakeRunner = (f: Fixture, runner: keyof typeof INSTALL): void => {
  writeFileSync(
    join(f.bin, runner),
    `#!/bin/sh
[ "$1" = "${INSTALL[runner]}" ] && exit 0
${runner === "bun" ? `[ "$1" = "run" ] || exec '${process.execPath}' "$@"\n` : ""}pwd -P > "$LOGS/check-cwd"
printf '%s\\n' "$*" >> "$LOGS/check-calls"
n=$(wc -l < "$LOGS/check-calls" | tr -d ' ')
code=$( [ -f "$LOGS/check-exits" ] && sed -n "\${n}p" "$LOGS/check-exits")
echo "check $n started"
echo "lint error in src.ts on run $n" >&2
exit \${code:-0}
`,
    { mode: 0o755 },
  );
};

const checkExits = (f: Fixture, codes: number[]): void => writeFileSync(join(f.logs, "check-exits"), codes.map((code) => `${code}\n`).join(""));

const checkCalls = (f: Fixture): string[] =>
  existsSync(join(f.logs, "check-calls")) ? readFileSync(join(f.logs, "check-calls"), "utf8").split("\n").filter(Boolean) : [];

const checking = (files: Record<string, string> = { "package.json": MANIFEST, "package-lock.json": "{}\n" }, runner: keyof typeof INSTALL = "npm"): Fixture => {
  const f = fixture();
  commitToBase(f, files);
  fakeRunner(f, runner);
  assert.equal(prepare(f).status, 0);
  return f;
};

const checksOf = (f: Fixture): Record<string, unknown>[] => launchRecord(worktreeOf(f)).checks as Record<string, unknown>[];

const headOf = (f: Fixture, rev = "HEAD"): string => git(worktreeOf(f), "rev-parse", rev);

const implementAt = (f: Fixture) => run(f, ["implement", "--worktree", worktreeOf(f)]);

const assertOneCommitOnBase = (f: Fixture): void => {
  assert.equal(headOf(f, "HEAD^"), baseOf(f));
  assert.equal(git(worktreeOf(f), "log", "-1", "--format=%s"), `${FEATURE_TITLE} (#${ISSUE})`);
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "");
};

test("after a session that does not commit, launch.ts runs check:feedback with npm in the worktree and commits one commit on the base", () => {
  const f = checking();
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  const result = implementAt(f);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(checkCalls(f), ["run check:feedback"]);
  assert.equal(readFileSync(join(f.logs, "check-cwd"), "utf8").trim(), git(worktreeOf(f), "rev-parse", "--show-toplevel"));
  assertOneCommitOnBase(f);
  const [check] = checksOf(f);
  assert.deepEqual(Object.keys(check).sort(), ["at", "exit_code", "log_tail", "n", "outcome", "tree"]);
  assert.equal(check.n, 1);
  assert.equal(check.outcome, "passed");
  assert.equal(check.exit_code, 0);
  assert.equal(check.tree, outputOf(result).tree);
});

test("in a repository with bun.lock, launch.ts runs check:feedback with bun in the worktree and records a passed check", () => {
  const f = checking({ "package.json": MANIFEST, "bun.lock": "{}\n" }, "bun");
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  const result = implementAt(f);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(checkCalls(f), ["run check:feedback"]);
  assert.equal(readFileSync(join(f.logs, "check-cwd"), "utf8").trim(), git(worktreeOf(f), "rev-parse", "--show-toplevel"));
  assert.equal(checksOf(f)[0].outcome, "passed");
});

test("when check:feedback exits non-zero, implement stops with check-failed, commits nothing, and records a failed check with the output tail", () => {
  const f = checking();
  checkExits(f, [2]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  const out = assertStopped(implementAt(f), "check-failed");
  assert.match(String(out.detail), /check:feedback exited 2/);
  assert.equal(headOf(f), baseOf(f));
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "?? CHANGE.md");
  const checks = checksOf(f);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].outcome, "failed");
  assert.equal(checks[0].exit_code, 2);
  assert.match(String(checks[0].log_tail), /check 1 started/);
  assert.match(String(checks[0].log_tail), /lint error in src\.ts on run 1/);
  assert.equal(typeof (launchRecord(worktreeOf(f)).implement as Record<string, unknown>).at, "string");
});

test("continue called directly after a failed check resumes the session with the check command, exit code, and output tail between the markers", () => {
  const f = checking();
  checkExits(f, [3]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertStopped(implementAt(f), "check-failed");
  fakeContinuer(f, `${EDIT_FILE}echo '{"type":"result","session_id":"s-1","result":"fixed","total_cost_usd":0.4,"duration_ms":800}'\n`);
  const result = continueWork(f);
  assert.equal(result.status, 0, result.stdout);
  const stdin = readFileSync(join(f.logs, "continue-stdin"), "utf8");
  assert.ok(stdin.includes("`npm run check:feedback`"), stdin);
  assert.ok(stdin.includes("exit code 3"), stdin);
  assert.match(stdin, /\nCHECK_OUTPUT_BEGIN\ncheck 1 started\nlint error in src\.ts on run 1\nCHECK_OUTPUT_END\n/);
  assert.deepEqual(checksOf(f).map((check) => check.outcome), ["failed", "passed"]);
  assertOneCommitOnBase(f);
});

const CONTINUED: Turn = { edit: true, reply: { session_id: "s-1", result: "continued", total_cost_usd: 0.4, duration_ms: 800 } };

test("run calls continue after a failed check, and when the next check passes it commits, reviews, and completes", () => {
  const f = checking();
  checkExits(f, [1, 0]);
  fakeRounds(f, { implement: [IMPLEMENTED], continue: [CONTINUED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stdout);
  const out = outputOf(result);
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(
    (out.steps as Record<string, unknown>[]).map(({ action, ok, reason }) => [action, ok, reason]),
    [
      ["implement", false, "check-failed"],
      ["continue", true, undefined],
      ["review", true, undefined],
    ],
  );
  const continued = roundCalls(f).filter((call) => call.role === "continue");
  assert.equal(continued.length, 1);
  const stdin = readFileSync(join(f.logs, "continue-0-stdin"), "utf8");
  assert.match(stdin, /\nCHECK_OUTPUT_BEGIN\ncheck 1 started\nlint error in src\.ts on run 1\nCHECK_OUTPUT_END\n/);
  assert.deepEqual(checksOf(f).map((check) => check.outcome), ["failed", "passed"]);
  assertOneCommitOnBase(f);
});

test("run stops with check-failed when the check after continue also fails, and commits nothing", () => {
  const f = checking();
  checkExits(f, [1, 1]);
  fakeRounds(f, { implement: [IMPLEMENTED], continue: [CONTINUED] });
  const out = assertStopped(runLaunch(f), "check-failed");
  assert.deepEqual(
    (out.steps as Record<string, unknown>[]).map(({ action, reason }) => [action, reason]),
    [
      ["implement", "check-failed"],
      ["continue", "check-failed"],
    ],
  );
  assert.deepEqual(checksOf(f).map((check) => check.n), [1, 2]);
  assert.equal(headOf(f), baseOf(f));
  assert.deepEqual(roundCalls(f).map((call) => call.role), ["implement", "continue"]);
});

test("in a repository without a check:feedback script or without a lockfile, launch.ts commits without running a check and writes no checks", () => {
  const cases: [string, () => Fixture][] = [
    ["no package.json", () => implemented()],
    [
      "no lockfile",
      () => {
        const f = checking({ "package.json": MANIFEST });
        fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
        assert.equal(implementAt(f).status, 0);
        return f;
      },
    ],
    [
      "no check:feedback script",
      () => {
        const f = checking({ "package.json": `${JSON.stringify({ scripts: { check: "exit 1" } })}\n`, "package-lock.json": "{}\n" });
        fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
        assert.equal(implementAt(f).status, 0);
        return f;
      },
    ],
  ];
  for (const [label, arrange] of cases) {
    const f = arrange();
    assert.equal(Object.hasOwn(launchRecord(worktreeOf(f)), "checks"), false, label);
    assert.deepEqual(checkCalls(f), [], label);
    assertOneCommitOnBase(f);
  }
});

test("a repair amends the one commit on the base, and a later turn on the same tree does not run the passed check again", () => {
  const f = checking();
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assert.equal(implementAt(f).status, 0);
  const implementedCommit = headOf(f);
  fakeReviewer(f, REJECTED);
  assert.equal(review(f).status, 0);

  fakeRepairer(f, EDIT_FILE + REPAIR_REPLY);
  assert.equal(repair(f).status, 0);
  assertOneCommitOnBase(f);
  assert.notEqual(headOf(f), implementedCommit);
  assert.deepEqual(git(worktreeOf(f), "diff", "--name-only", baseOf(f), "HEAD").split("\n"), ["CHANGE.md", "README.md"]);
  assert.equal(checkCalls(f).length, 2);

  fakeReviewer(f, BOTH_OPEN);
  assert.equal(review(f).status, 0);
  const repairedCommit = headOf(f);
  fakeRepairer(f, REPAIR_REPLY);
  assert.equal(repair(f).status, 0);
  assert.equal(checkCalls(f).length, 2);
  assert.equal(checksOf(f).length, 2);
  assert.equal(headOf(f), repairedCommit);
});
