/// <reference types="node" />
import type { WorktreeStep } from "./_launch-step.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import {
  holdersOf,
  ISSUE,
  prepare,
  committed,
  rewriteLaunch,
  git,
  publishedOnce,
  withPulls,
  matchingPull,
  ISSUE_REPLY,
  digestOf,
  fixture,
  fakeGh,
  run,
  runLaunch,
  writeBody,
  assertSucceeded,
  outputOf,
  assertStopped,
  worktreeOf,
  launchRecord,
  implemented,
  fakeRounds,
  roundCalls,
  prepared,
  CHANGED_BODY,
  pidsIn,
  waitFor,
  launchFile,
  agree,
  AGREED_DIGEST,
  recordFilesOf,
  groupRunning,
  endWaiting,
  implementWaiting,
  killedLaunch,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("agree after the body changed returns changed true with the title and body gh returned, rewrites only issue_digest, and starts no claude", () => {
  const f = implemented();
  const before = launchRecord(worktreeOf(f));
  fakeGh(f, CHANGED_BODY);
  fakeRounds(f, {});
  const fields = assertSucceeded(agree(f));
  assert.deepEqual(fields, {
    action: "agree",
    ok: true,
    issue: ISSUE,
    issue_digest: AGREED_DIGEST,
    changed: true,
    title: CHANGED_BODY.title,
    body: CHANGED_BODY.body,
  });
  assert.deepEqual(launchRecord(worktreeOf(f)), {
    ...before,
    issue_digest: AGREED_DIGEST,
  });
  assert.deepEqual(roundCalls(f), []);
});

test("agree on an unchanged Issue succeeds with changed false and leaves launch.json as it was", () => {
  const f = implemented();
  const before = launchFile(f);
  fakeRounds(f, {});
  const out = assertSucceeded(agree(f));
  assert.ok(existsSync(holdersOf(f)));
  assert.deepEqual(recordFilesOf(f), []);
  assert.equal(out.changed, false);
  assert.equal(out.issue_digest, digestOf(ISSUE_REPLY));
  assert.equal(launchFile(f), before);
  assert.deepEqual(roundCalls(f), []);
});

test("agree rejects a missing record or invalid Issue and leaves launch.json as it was", () => {
  const unprepared = fixture();
  assertStopped(
    run(unprepared, { action: "agree", worktree: unprepared.repo }),
    "not-prepared",
  );

  const cases: [string, Record<string, unknown> | null][] = [
    ["issue-unreadable", null],
    [
      "issue-unreadable",
      { ...CHANGED_BODY, url: "https://github.com/owner/repo/pull/42" },
    ],
    ["issue-unreadable", { ...ISSUE_REPLY, body: undefined }],
    ["issue-empty", { ...CHANGED_BODY, body: "" }],
    ["issue-untyped", { ...CHANGED_BODY, title: "No type" }],
    ["issue-not-open", { ...CHANGED_BODY, state: "CLOSED" }],
  ];
  for (const [reason, reply] of cases) {
    const f = implemented();
    const before = launchFile(f);
    fakeGh(f, reply);
    const out = assertStopped(agree(f), reason);
    assert.equal(out.action, "agree", reason);
    assert.equal(launchFile(f), before, reason);
    if (reason === "issue-not-open") assert.match(String(out.detail), /CLOSED/);
  }
});

test("after launch.ts is killed and its claude's process group is ended, agree succeeds and leaves no record", async () => {
  const f = prepared();
  const waiting = await killedLaunch(f);
  try {
    const [claude] = pidsIn(f, "hanging-claude-pids");
    process.kill(-claude, "SIGKILL");
    assert.ok(await waitFor(() => !groupRunning(claude), 5_000));
    assert.equal(agree(f).status, 0);
    assert.deepEqual(recordFilesOf(f), []);
  } finally {
    endWaiting(f, waiting);
  }
});

test("agree on another fixture's worktree succeeds while implement waits on one worktree", async () => {
  const f = prepared();
  const other = prepared();
  const waiting = await implementWaiting(f);
  try {
    assert.equal(agree(other).status, 0);
  } finally {
    endWaiting(f, waiting);
  }
});

test("local-only agreement blocks every publication action until explicitly released", () => {
  const f = fixture();
  assert.equal(
    prepare(f, { restrictions: { no_publish: true, check_required: true } })
      .status,
    0,
  );
  const call = (
    action: WorktreeStep["action"],
    options: Omit<WorktreeStep, "worktree" | "action"> = {},
  ) => run(f, { action, worktree: worktreeOf(f), ...options });
  assert.equal(call("agree").status, 0);
  for (const action of [
    "body",
    "publishable",
    "published",
    "publish",
    "ready",
  ] as const) {
    assertStopped(
      call(action, action === "publish" ? { bodyDigest: "a".repeat(64) } : {}),
      "no-publish",
      "report",
    );
  }
  assert.equal(
    run(f, [
      "resume",
      worktreeOf(f),
      "--agree",
      "a".repeat(64),
      "--allow-publish",
      "--no-publish",
    ]).status,
    2,
  );
  assert.equal(
    call("agree", { restrictions: { no_publish: false } }).status,
    0,
  );
  assertStopped(call("body"), "not-accepted");
  assert.equal(outputOf(call("inspect")).check_required, true);
});

test("required check belongs to the reviewed tree and cannot be bypassed by calling body directly", () => {
  const f = committed();
  const worktree = worktreeOf(f);
  assert.equal(agree(f, { restrictions: { check_required: true } }).status, 0);
  const check = (tree: string) =>
    rewriteLaunch(f, (stored) => ({
      ...stored,
      checks: [{ tree, outcome: "passed", exit_code: 0 }],
    }));
  assertStopped(writeBody(f), "check-unverified");
  check("b".repeat(40));
  assertStopped(writeBody(f), "check-unverified");
  check(git(worktree, "rev-parse", "HEAD^{tree}"));
  assertStopped(writeBody(f), "check-unverified");
});

test("agree rechecks a recorded PR on resume and leaves ready reversal to a human", () => {
  const f = publishedOnce();
  withPulls(f, [
    matchingPull(f, {
      base: { ref: "main", repo: { full_name: "other/repo" } },
    }),
  ]);
  assertStopped(agree(f), "pr-mismatch");
  withPulls(f, [matchingPull(f, { state: "closed" })]);
  assertStopped(agree(f), "pr-mismatch");
  withPulls(f, [matchingPull(f, { draft: false })]);
  assertStopped(agree(f), "pr-ready", "ask");
  withPulls(f, [matchingPull(f)]);
  assert.equal(outputOf(agree(f)).changed, false);
});

test("run cannot report local completion when the required check never ran", () => {
  const f = committed();
  const out = assertStopped(
    runLaunch(f, { restrictions: { no_publish: true, check_required: true } }),
    "check-unverified",
    "ask",
  );
  assert.equal(out.verdict, "accepted");
  assertStopped(runLaunch(f), "check-unverified", "ask");
  assertStopped(writeBody(f), "no-publish", "report");
});

test("restoring the text before any intermediate review does not revive the accepted tree", () => {
  const f = committed();
  const call = () => run(f, { action: "body", worktree: worktreeOf(f) });
  assertSucceeded(call());
  fakeGh(f, CHANGED_BODY);
  assertSucceeded(agree(f));
  fakeGh(f, ISSUE_REPLY);
  assertSucceeded(agree(f));
  assertStopped(call(), "not-accepted");
});
