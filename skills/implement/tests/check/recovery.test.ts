import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { treeHash } from "../../../_lib/gate.ts";
import {
  implementAndFinalize,
  acceptAndFinalize,
  finalize,
  judging,
  allStates,
  CLEAN,
  assertStopped,
  baseOf,
  commitToBase,
  continueWork,
  EDIT_FILE,
  fakeClaude,
  fakeContinuer,
  fakeRereader,
  fakeReviewer,
  fakeRounds,
  roundWorker,
  checkedPackage,
  type Fixture,
  fixture,
  git,
  IMPLEMENTED,
  launchFile,
  launchRecord,
  assertSucceeded,
  outputOf,
  prepare,
  REJECTED,
  REPAIRED,
  REREAD_REPLY,
  review,
  rewriteLaunch,
  roundCalls,
  run,
  runLaunch,
  SESSION_CHANGE,
  SESSION_REPLY,
  implementAt,
  headOf,
  type Turn,
  worktreeOf,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import { agreedAfterChange, publishable } from "../fixtures/publish.ts";

import {
  MANIFEST,
  checking,
  checkExits,
  checksOf,
  assertOneCommitOnBase,
} from "./fixture.ts";

useLaunchFixture();

test("when check:feedback exits non-zero, implement stops with check-failed, commits nothing, and records a failed check with the output tail", () => {
  const f = checking();
  checkExits(f, [2]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  const out = assertStopped(implementAndFinalize(f), "check-failed", "ask");
  assert.deepEqual(out.next, {
    action: "ask",
    condition: "check-retry",
    args: ["resume", worktreeOf(f), "--recover", "continue"],
  });
  assert.match(String(out.detail), /check:feedback exited 2/);
  assert.equal(headOf(f), baseOf(f));
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "?? CHANGE.md");
  const checks = checksOf(f);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].outcome, "failed");
  assert.equal(checks[0].exit_code, 2);
  assert.match(String(out.detail), /last_check.log_tail/);
  assert.deepEqual(
    outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) })).last_check,
    checks[0],
  );
  assert.match(String(checks[0].log_tail), /check 1 started/);
  assert.match(String(checks[0].log_tail), /lint error in src\.ts on run 1/);
  assert.equal(
    typeof (launchRecord(worktreeOf(f)).implement as Record<string, unknown>)
      .at,
    "string",
  );
});

test("continue called directly after a failed check resumes the session with the check command, exit code, and output tail between the markers", () => {
  const f = checking();
  checkExits(f, [3]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertStopped(implementAndFinalize(f), "check-failed");
  fakeContinuer(
    f,
    `${EDIT_FILE}echo '{"type":"result","session_id":"s-1","result":"fixed","total_cost_usd":0.4,"duration_ms":800}'\n`,
  );
  const result = continueWork(f);
  assert.equal(result.status, 0, result.stdout);
  assertSucceeded(acceptAndFinalize(f));
  const stdin = readFileSync(join(f.logs, "continue-stdin"), "utf8");
  assert.ok(stdin.includes("`npm run check:feedback`"), stdin);
  assert.ok(stdin.includes("exit code 3"), stdin);
  assert.match(
    stdin,
    /\nCHECK_OUTPUT_BEGIN\ncheck 1 started\nlint error in src\.ts on run 1\nCHECK_OUTPUT_END\n/,
  );
  assert.deepEqual(
    checksOf(f).map((check) => check.outcome),
    ["failed", "passed"],
  );
  assertOneCommitOnBase(f);
});

const CONTINUED: Turn = {
  edit: true,
  reply: {
    session_id: "s-1",
    result: "continued",
    total_cost_usd: 0.4,
    duration_ms: 800,
  },
};

test("run calls continue after a failed check, and when the next check passes it commits, reviews, and completes", () => {
  const f = checking();
  checkExits(f, [1, 0]);
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    continue: [CONTINUED],
    self: Array(5).fill(CLEAN.self),
    independent: Array(5).fill(CLEAN.independent),
  });
  const out = assertSucceeded(runLaunch(f));
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(
    (out.steps as Record<string, unknown>[]).map(({ action, ok, reason }) => [
      action,
      ok,
      reason,
    ]),
    [
      ["implement", true, undefined],
      ["review", true, undefined],
      ["continue", true, undefined],
      ["review", true, undefined],
    ],
  );
  const continued = roundCalls(f).filter((call) => call.role === "continue");
  assert.equal(continued.length, 1);
  const stdin = readFileSync(join(f.logs, "continue-0-stdin"), "utf8");
  assert.match(
    stdin,
    /\nCHECK_OUTPUT_BEGIN\ncheck 1 started\nlint error in src\.ts on run 1\nCHECK_OUTPUT_END\n/,
  );
  assert.deepEqual(
    checksOf(f).map((check) => check.outcome),
    ["failed", "passed"],
  );
  assertOneCommitOnBase(f);
});

const actionsOf = (out: Record<string, unknown>) =>
  (out.steps as Record<string, unknown>[]).map(({ action }) => action);

const assertWaiting = (f: Fixture, detail: unknown): void => {
  const record = launchFile(f);
  const tree = treeHash(worktreeOf(f));
  const head = headOf(f);
  const repeated = assertStopped(runLaunch(f), "check-failed", "ask");
  assert.equal(repeated.detail, detail);
  assert.deepEqual(repeated.steps, []);
  assert.equal(launchFile(f), record);
  assert.equal(treeHash(worktreeOf(f)), tree);
  assert.equal(headOf(f), head);
};

const retryAndReview = (f: Fixture): void => {
  fakeRounds(f, {
    continue: Array(5).fill(CONTINUED),
    self: Array(5).fill(CLEAN.self),
    independent: Array(5).fill(CLEAN.independent),
  });
  const retry = continueWork(f);
  assert.equal(retry.status, 0, retry.stdout);
  const reviewed = assertSucceeded(runLaunch(f));
  assert.equal(checksOf(f).at(-1)?.outcome, "passed");
  assert.deepEqual(actionsOf(reviewed), ["review"]);
  assert.equal(reviewed.verdict, "accepted");
};

const failedContinue = (f: Fixture, first = 1) => {
  checkExits(f, first ? [first, 2] : [2]);
  fakeRounds(f, {
    self: Array(4).fill(CLEAN.self),
    independent: Array(4).fill(CLEAN.independent),
    implement: [first ? IMPLEMENTED : { reply: IMPLEMENTED.reply }],
    continue: [CONTINUED, CONTINUED],
  });
  if (first === 0) assertStopped(implementAt(f), "not-done");
  return assertStopped(runLaunch(f), "check-failed");
};

for (const first of [1, 0]) {
  test(`run waits after continue fails its check following an implement check that exited ${first}`, () => {
    const f = checking();
    const out = failedContinue(f, first);
    assert.deepEqual(
      (out.steps as Record<string, unknown>[]).map(({ action, reason }) => [
        action,
        reason,
      ]),
      [
        ...(first
          ? [
              ["implement", undefined],
              ["review", undefined],
            ]
          : []),
        ["continue", undefined],
        ["review", undefined],
      ],
    );
    assert.equal(headOf(f), baseOf(f));
    assertWaiting(f, out.detail);
    assert.deepEqual(
      checksOf(f).map(({ n, action }) => [n, action]),
      [...(first ? [[1, "implement"]] : []), [first ? 2 : 1, "continue"]],
    );
    assertStopped(publishable(f), "not-accepted");
    writeFileSync(join(worktreeOf(f), "README.md"), "edited while waiting");
    assertWaiting(f, out.detail);
    retryAndReview(f);
  });
}

test("run automatically continues after a failed repair check", () => {
  const f = checking();
  checkExits(f, [1, 2]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  fakeReviewer(f, REJECTED);
  assertSucceeded(review(f));
  fakeRounds(f, {
    repair: [REPAIRED],
    continue: [CONTINUED],
    self: [{ reply: judging("s2", allStates("fixed")) }, CLEAN.self],
    independent: [
      { reply: judging("i2", allStates("fixed")) },
      CLEAN.independent,
    ],
  });
  const out = assertStopped(runLaunch(f), "check-failed");
  assert.deepEqual(actionsOf(out), ["repair", "review", "continue", "review"]);
  assert.deepEqual(
    checksOf(f).map(({ action }) => action),
    ["repair", "continue"],
  );
});

test("after agree, a failed reread check on the same tree gets an automatic correction", () => {
  const f = checking();
  failedContinue(f);
  agreedAfterChange(() => f);
  checkExits(f, [1, 2, 3, 0]);
  fakeRounds(f, {
    reread: [{ reply: CONTINUED.reply }],
    continue: [CONTINUED, CONTINUED],
    self: Array(5).fill(CLEAN.self),
    independent: Array(5).fill(CLEAN.independent),
  });
  const out = outputOf(runLaunch(f));
  assert.deepEqual(actionsOf(out), ["reread", "review", "continue", "review"]);
  assert.equal(out.verdict, "accepted");
  const [, continued, reread] = checksOf(f);
  assert.equal(reread.tree, continued.tree);
  assert.equal(reread.action, "reread");
});

test("a failed check with missing action cannot trigger an automatic retry", () => {
  const f = checking();
  checkExits(f, [1]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertStopped(implementAndFinalize(f), "check-failed");
  const checks = checksOf(f);
  delete checks[0].action;
  rewriteLaunch(f, (stored) => ({ ...stored, checks }));
  const before = launchFile(f);
  assertStopped(runLaunch(f), "not-prepared");
  assert.equal(launchFile(f), before);
});

for (const [path, edit, original] of [
  ["package.json", "echo '{}' > package.json", MANIFEST],
  ["package-lock.json", "rm package-lock.json", "{}\n"],
]) {
  test(`when reread disables checks via ${path}, run keeps the implement failure until checks are restored`, () => {
    const f = checking();
    checkExits(f, [3]);
    fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
    const failure = assertStopped(implementAndFinalize(f), "check-failed");
    const checks = checksOf(f);
    agreedAfterChange(() => f);
    fakeRereader(f, `${edit}\n${REREAD_REPLY}`);
    const stopped = assertStopped(runLaunch(f), "check-failed");
    assert.deepEqual(actionsOf(stopped), ["reread"]);
    assert.equal(headOf(f), baseOf(f));
    assert.equal(stopped.detail, failure.detail);
    assert.deepEqual(checksOf(f), checks);
    assertWaiting(f, failure.detail);
    writeFileSync(join(worktreeOf(f), path), original);
    retryAndReview(f);
  });
}

for (const lock of ["untracked", "staged", "committed"]) {
  test(`reread removing the only ${lock} lockfile change preserves the failed check across resumes`, () => {
    const f = fixture();
    const committed = lock === "committed";
    const command = committed
      ? "grep -q broken package-lock.json && exit 3\nexit 0"
      : "exit 3";
    commitToBase(f, {
      "package.json": JSON.stringify({
        scripts: { "check:feedback": committed ? "echo checked" : "exit 3" },
      }),
    });
    writeFileSync(join(f.bin, "npm"), `#!/bin/sh\n${command}\n`, {
      mode: 0o755,
    });
    assertSucceeded(prepare(f));
    const stage = lock === "staged" ? "git add package-lock.json\n" : "";
    fakeClaude(f, "echo '{}' > package-lock.json\n" + stage + SESSION_REPLY);
    if (committed) {
      assertSucceeded(implementAt(f));
      assertSucceeded(acceptAndFinalize(f));
      writeFileSync(join(worktreeOf(f), "package-lock.json"), "broken");
      assertSucceeded(run(f, { action: "rejoin", worktree: worktreeOf(f) }));
      fakeReviewer(f, CLEAN);
      assertSucceeded(review(f));
    }
    const failed = assertStopped(
      committed ? finalize(f) : implementAndFinalize(f),
      "check-failed",
    );
    agreedAfterChange(() => f);
    fakeRereader(f, "rm package-lock.json\n" + REREAD_REPLY);
    const first = assertStopped(runLaunch(f), "check-failed");
    assert.equal(first.detail, failed.detail);
    assert.deepEqual(
      (first.steps as Record<string, unknown>[]).map((step) => step.action),
      ["reread"],
    );
    const again = assertStopped(runLaunch(f), "check-failed");
    assert.equal(again.detail, failed.detail);
    assert.deepEqual(again.steps, []);
  });
}

test("review overlaps isolation, discards the rejected snapshot and commits only the checked repair", () => {
  const f = fixture();
  commitToBase(f, {
    ".gitignore": "node_modules/\n",
    ...checkedPackage("sh check.sh"),
    "check.sh": `if [ "$REIN_FULL" != 1 ]; then echo development >> "$LOGS/local"; exit 0; fi
pwd -P >> "$LOGS/snapshots"
if ! grep -q repair CHANGE.md; then sleep 10; echo stale > "$LOGS/stale"; exit 1; fi
echo repaired`,
  });
  assertSucceeded(prepare(f));
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    repair: [REPAIRED],
    self: [REJECTED.self as Turn, { reply: judging("s2", allStates("fixed")) }],
    independent: [
      REJECTED.independent as Turn,
      { reply: judging("i2", allStates("fixed")) },
    ],
  });
  roundWorker(f, {
    beforeReply: `
if (role === "self") {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (fs.existsSync(logs + "/snapshots") && fs.readFileSync(logs + "/snapshots","utf8").trim().split("\\n").length > index) break;
    Bun.sleepSync(10);
  }
  if (Date.now() >= deadline || fs.existsSync(logs + "/local")) process.exit(1);
}
if (role === "repair" && fs.existsSync(fs.readFileSync(logs + "/snapshots","utf8").trim())) process.exit(1);`,
  });
  assertSucceeded(runLaunch(f));
  assert.equal(
    readFileSync(join(f.logs, "snapshots"), "utf8").trim().split("\n").length,
    2,
  );
  assert.equal(readFileSync(join(f.logs, "local"), "utf8"), "development\n");
  assert.equal(existsSync(join(f.logs, "stale")), false);
  assert.equal(checksOf(f).length, 1);
  assert.equal(checksOf(f)[0].tree, headOf(f, "HEAD^{tree}"));
  assert.match(String(checksOf(f)[0].log_tail), /repaired/);
  assertOneCommitOnBase(f);
});
