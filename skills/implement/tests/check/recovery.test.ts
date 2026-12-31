import { setup, stubBun } from "../verification/fixtures/setup.ts";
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
  outputOf,
  type Turn,
  twoReviews,
  fakeClaude,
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
  prepare,
  REJECTED,
  REPAIRED,
  REREAD_REPLY,
  review,
  roundCalls,
  run,
  runLaunch,
  SESSION_CHANGE,
  SESSION_REPLY,
  implementAt,
  headOf,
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
  const out = assertStopped(implementAndFinalize(f), "check-failed", "verify");
  assert.deepEqual(out.next, {
    action: "verify",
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

test("only an explicit diagnosis for the failed tree can request a correction", () => {
  const { f, start, resume, roles } = setup(
    { ...twoReviews, continue: [{ ...IMPLEMENTED, edit: true }] },
    true,
  );
  stubBun(f, 'if [ "$1" = run ] && [ "$2" = check:feedback ]; then exit 3; fi');
  const failure = assertStopped(start(), "check-failed");
  stubBun(f);
  const args = (failure.next as { args: string[] }).args;
  const reason = "New src.ts import fails lint on this change only";
  const tree = checksOf(f)[0].tree;
  const correct = (input: object) => run(f, args, {}, JSON.stringify(input));
  assertStopped(correct({ tree: baseOf(f), reason }), "tree-changed");
  assertStopped(correct({ tree }), "confirmation-mismatch");
  assert.ok(!roles().includes("continue"));
  assertSucceeded(correct({ tree, reason }));
  assert.ok(
    readFileSync(join(f.logs, "continue-0-stdin"), "utf8").includes(reason),
  );
  assertSucceeded(resume());
  assert.deepEqual(
    checksOf(f).map((c) => c.outcome),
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
  const repeated = assertStopped(runLaunch(f), "check-failed", "verify");
  assert.equal(repeated.detail, detail);
  assert.deepEqual(repeated.steps, []);
  assert.equal(launchFile(f), record);
  assert.equal(treeHash(worktreeOf(f)), tree);
  assert.equal(headOf(f), head);
};

test("a failed final check stops until an explicit retry, without editing or reviewing again", () => {
  const f = checking();
  checkExits(f, [1, 0]);
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    self: [CLEAN.self],
    independent: [CLEAN.independent],
  });
  const failed = assertStopped(runLaunch(f), "check-failed", "verify");
  assert.deepEqual(actionsOf(failed), ["implement", "review"]);
  assert.equal(headOf(f), baseOf(f));
  assertWaiting(f, failed.detail);
  assertStopped(publishable(f), "check-failed");
  const calls = roundCalls(f);
  assertSucceeded(continueWork(f));
  assert.deepEqual(roundCalls(f), calls);
  assert.deepEqual(
    checksOf(f).map((c) => c.outcome),
    ["failed", "passed"],
  );
  assertOneCommitOnBase(f);
});

test("a failed repair check stops without another worker", () => {
  const f = checking();
  checkExits(f, [1, 2]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  fakeReviewer(f, REJECTED);
  assertSucceeded(review(f));
  fakeRounds(f, {
    repair: [REPAIRED],
    self: [{ reply: judging("s2", allStates("fixed")) }, CLEAN.self],
    independent: [
      { reply: judging("i2", allStates("fixed")) },
      CLEAN.independent,
    ],
  });
  const out = assertStopped(runLaunch(f), "check-failed");
  assert.deepEqual(actionsOf(out), ["repair", "review"]);
  assertWaiting(f, out.detail);
});

test("a failed reread check on the same tree requires an explicit retry", () => {
  const f = checking();
  checkExits(f, [1, 2, 0]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertStopped(implementAndFinalize(f), "check-failed");
  agreedAfterChange(() => f);
  fakeRounds(f, {
    reread: [{ reply: IMPLEMENTED.reply }],
    self: [CLEAN.self],
    independent: [CLEAN.independent],
  });
  const out = assertStopped(runLaunch(f), "check-failed");
  assert.deepEqual(actionsOf(out), ["reread", "review"]);
  assert.equal(checksOf(f)[1].tree, checksOf(f)[0].tree);
  assertSucceeded(continueWork(f));
  assertOneCommitOnBase(f);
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
    assertStopped(continueWork(f), "check-unverified");
    fakeReviewer(f, CLEAN);
    assertSucceeded(review(f));
    assertSucceeded(continueWork(f));
    assertOneCommitOnBase(f);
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
