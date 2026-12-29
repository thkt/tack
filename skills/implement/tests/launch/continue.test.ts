import { treeHash } from "../../../_lib/gate_record.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  commitAll,
  assertSucceeded,
  assertInvalidated,
  ISSUE_REPLY,
  type Fixture,
  git,
  commitFile,
  fixture,
  fakeGh,
  SESSION_CHANGE,
  run,
  outputOf,
  assertStopped,
  worktreeOf,
  baseOf,
  launchRecord,
  implemented,
  assertResumedSession,
  flagValue,
  EDIT_FILE,
  rewriteLaunch,
  moveBaseToParent,
  prepared,
  CHANGED_BODY,
  launchFile,
  continueWork,
  CONTINUE_REPLY,
  fakeContinuer,
  unfinished,
  indexBroken,
  type Continued,
  assertIncludesAll,
  useLaunchFixture,
  callCount,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

const assertContinuePrompt = (stdin: string, base: string): void =>
  assertIncludesAll(stdin, [
    "judged it not done",
    "#42",
    "owner/repo",
    `git diff ${base}`,
    "Do not commit. After your turn ends, launch.ts runs",
  ]);

test("continue on a worktree whose implement stopped with not-done resumes the implement session without a fork and passes the full prompt on stdin", () => {
  const f = unfinished();
  const implementArgs = readFileSync(join(f.logs, "args"), "utf8").split("\n");
  fakeContinuer(f, SESSION_CHANGE + CONTINUE_REPLY);
  const result = continueWork(f);
  assert.equal(result.status, 0, result.stderr);
  const args = assertResumedSession(f, "continue");
  assert.equal(
    flagValue(args, "--allowedTools"),
    flagValue(implementArgs, "--allowedTools"),
  );
  assertContinuePrompt(
    readFileSync(join(f.logs, "continue-stdin"), "utf8"),
    baseOf(f),
  );
});

test("continue gives claude the base commit that launch.json records, not HEAD or origin's main", () => {
  const f = unfinished();
  const base = moveBaseToParent(f);
  writeFileSync(join(worktreeOf(f), "README.md"), "uncommitted\n");
  fakeContinuer(f, SESSION_CHANGE + CONTINUE_REPLY);
  assertSucceeded(continueWork(f));
  assertContinuePrompt(
    readFileSync(join(f.logs, "continue-stdin"), "utf8"),
    base,
  );
});

test("continue reports ok, appends round 1 to continues with done true, and passes --model when the child edits the candidate", () => {
  const f = unfinished();
  const before = launchRecord(worktreeOf(f)) as {
    implement: Record<string, unknown>;
  };
  fakeContinuer(f, EDIT_FILE + SESSION_CHANGE + CONTINUE_REPLY);
  const result = continueWork(f, { model: "sonnet" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    flagValue(
      readFileSync(join(f.logs, "continue-args"), "utf8").split("\n"),
      "--model",
    ),
    "sonnet",
  );
  const out = outputOf(result);
  const tree = treeHash(worktreeOf(f));
  assert.ok(tree);
  assert.notEqual(out.tree, before.implement.tree);
  assert.deepEqual(out, {
    action: "continue",
    ok: true,
    round: 1,
    session_id: "s-1",
    tree,
    changed: true,
    result: "continued",
    cost_usd: 0.4,
    duration_ms: 800,
  });
  const { continues, ...rest } = launchRecord(worktreeOf(f)) as Continued;
  assert.deepEqual(rest, {
    ...before,
    integration: { action: "continue", tree },
  });
  assert.ok(!Number.isNaN(Date.parse(String(continues[0]?.at))));
  assert.deepEqual(continues, [
    {
      round: 1,
      session_id: "s-1",
      tree,
      changed: true,
      done: true,
      reply: "continued",
      at: continues[0].at,
    },
  ]);
});

test("continue stops with not-done and appends a record with done false and changed false when the child changes nothing", () => {
  const f = unfinished();
  fakeContinuer(f, CONTINUE_REPLY);
  const out = assertStopped(continueWork(f), "not-done", "ask");
  assert.match(
    String(out.detail),
    /^HEAD of the worktree |^The worktree .* has uncommitted changes: /,
  );
  assert.deepEqual(Object.keys(out).sort(), [
    "action",
    "changed",
    "cost_usd",
    "detail",
    "duration_ms",
    "next",
    "ok",
    "reason",
    "result",
    "round",
    "session_id",
    "tree",
  ]);
  assert.equal(out.action, "continue");
  assert.equal(out.changed, false);
  const { continues } = launchRecord(worktreeOf(f)) as Continued;
  assert.equal(continues.length, 1);
  assert.equal(continues[0].done, false);
  assert.equal(continues[0].changed, false);
  assert.equal(continues[0].tree, out.tree);
});

test("continue records round 1 when continues is not an array, and an empty reply when the child's result is not a string", () => {
  const f = unfinished();
  rewriteLaunch(f, (stored) => ({ ...stored, continues: { round: 5 } }));
  fakeContinuer(
    f,
    `${SESSION_CHANGE}echo '{"type":"result","session_id":"s-1","result":7,"total_cost_usd":0.4,"duration_ms":800}'\n`,
  );
  const result = continueWork(f);
  assert.equal(assertSucceeded(result).round, 1);
  const { continues } = launchRecord(worktreeOf(f)) as Continued;
  assert.equal(continues.length, 1);
  assert.equal(continues[0].round, 1);
  assert.equal(continues[0].reply, "");
});

test("continue on a worktree whose status is done stops with nothing-to-continue and starts no claude, also when the Issue changed", () => {
  for (const issue of [ISSUE_REPLY, CHANGED_BODY]) {
    const f = implemented();
    const before = launchFile(f);
    fakeGh(f, issue);
    fakeContinuer(f, SESSION_CHANGE + CONTINUE_REPLY);
    assertStopped(continueWork(f), "nothing-to-continue");
    assert.equal(callCount(f, "continue"), 0);
    assert.equal(launchFile(f), before);
  }
});

test("continue on a finished worktree with two commits on the base leaves both commits for review and stops with nothing-to-continue before starting claude", () => {
  const f = implemented();
  const worktree = worktreeOf(f);
  commitAll(f, "first");
  commitFile(worktree, "SECOND.md", "second commit\n");
  assert.equal(git(worktree, "rev-list", "--count", `${baseOf(f)}..HEAD`), "2");
  const tree = git(worktree, "rev-parse", "HEAD^{tree}");
  fakeContinuer(f, SESSION_CHANGE + CONTINUE_REPLY);
  assertStopped(continueWork(f), "nothing-to-continue");
  assert.equal(callCount(f, "continue"), 0);
  assert.equal(git(worktree, "rev-parse", "HEAD^^"), baseOf(f));
  assert.equal(git(worktree, "rev-parse", "HEAD^{tree}"), tree);
});

test("continue stops with not-prepared, not-implemented, worktree-unreadable, requirements-changed, issue-unreadable, or child-failed and leaves launch.json as it was", () => {
  const unprepared = fixture();
  fakeContinuer(unprepared, CONTINUE_REPLY);
  assertStopped(
    run(unprepared, { action: "continue", worktree: unprepared.repo }),
    "not-prepared",
  );
  assert.equal(callCount(unprepared, "continue"), 0);

  const withGh = (reply: Record<string, unknown> | null) => () => {
    const f = unfinished();
    fakeGh(f, reply);
    return f;
  };
  const withIndexBroken = () => {
    const f = unfinished();
    indexBroken(f);
    return f;
  };
  const cases: [string, () => Fixture, string, number][] = [
    ["not-implemented", prepared, CONTINUE_REPLY, 0],
    ["worktree-unreadable", withIndexBroken, CONTINUE_REPLY, 0],
    ["requirements-changed", withGh(CHANGED_BODY), CONTINUE_REPLY, 0],
    ["issue-unreadable", withGh(null), CONTINUE_REPLY, 0],
    ["child-failed", unfinished, `${CONTINUE_REPLY}exit 3\n`, 1],
    ["child-failed", unfinished, "echo 'not json'\n", 1],
    [
      "child-failed",
      unfinished,
      `echo '{"type":"result","result":"continued"}'\n`,
      1,
    ],
  ];
  for (const [reason, arrange, body, calls] of cases) {
    const f = arrange();
    const before = launchFile(f);
    fakeContinuer(f, body);
    const out = assertStopped(continueWork(f), reason);
    assert.equal(out.action, "continue", reason);
    assert.equal(callCount(f, "continue"), calls, reason);
    if (reason === "requirements-changed")
      assertInvalidated(f, JSON.parse(before));
    else assert.equal(launchFile(f), before, reason);
    if (reason === "worktree-unreadable")
      assert.match(
        String(out.detail),
        /^git could not read the state of the worktree .*index/,
      );
  }
});

test("continue starts claude when called directly after a continue that ended with done false and left the tree unchanged", () => {
  const f = unfinished();
  fakeContinuer(f, CONTINUE_REPLY);
  assertStopped(continueWork(f), "not-done", "ask");
  const result = continueWork(f);
  assert.equal(callCount(f, "continue"), 2);
  assertStopped(result, "not-done");
  const { continues } = launchRecord(worktreeOf(f)) as Continued;
  assert.deepEqual(
    continues.map((entry) => entry.round),
    [1, 2],
  );
});
