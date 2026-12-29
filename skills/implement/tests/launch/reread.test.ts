import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertInvalidated,
  type Fixture,
  fixture,
  fakeGh,
  SESSION_CHANGE,
  run,
  assertSucceeded,
  assertStopped,
  worktreeOf,
  baseOf,
  launchRecord,
  implemented,
  assertResumedSession,
  flagValue,
  EDIT_FILE,
  moveBaseToParent,
  prepared,
  CHANGED_BODY,
  launchFile,
  reread,
  AGREED_DIGEST,
  REREAD_REPLY,
  fakeRereader,
  agreedAfterChange,
  assertIncludesAll,
  assertIssueInPrompt,
  useLaunchFixture,
  callCount,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

const assertRereadPrompt = (stdin: string, base: string): void => {
  assertIncludesAll(stdin, [
    "changed after you last read it",
    "#42",
    "owner/repo",
    `git diff ${base}`,
    "Do not commit. After your turn ends, launch.ts runs",
  ]);
  assertIssueInPrompt(stdin, CHANGED_BODY);
};

test("reread after agree resumes the implement session without a fork in the worktree and passes the full prompt on stdin", () => {
  const f = agreedAfterChange();
  fakeRereader(f, SESSION_CHANGE + REREAD_REPLY);
  const result = reread(f);
  assert.equal(result.status, 0, result.stderr);
  assertResumedSession(f, "reread");
  assertRereadPrompt(
    readFileSync(join(f.logs, "reread-stdin"), "utf8"),
    baseOf(f),
  );
});

test("reread gives claude the base commit that launch.json records, not HEAD or origin's main", () => {
  const f = agreedAfterChange();
  const base = moveBaseToParent(f);
  fakeRereader(f, SESSION_CHANGE + REREAD_REPLY);
  assertSucceeded(reread(f));
  assertRereadPrompt(readFileSync(join(f.logs, "reread-stdin"), "utf8"), base);
});

test("reread appends round 1 to rereads and reports it, with changed true when the child edits and false when it does not", () => {
  const cases: [string, string, boolean][] = [
    ["edits", EDIT_FILE + SESSION_CHANGE + REREAD_REPLY, true],
    ["no edit", REREAD_REPLY, false],
  ];
  for (const [label, body, changed] of cases) {
    const f = agreedAfterChange();
    const before = launchRecord(worktreeOf(f)) as {
      implement: Record<string, unknown>;
    };
    fakeRereader(f, body);
    const out = assertSucceeded(reread(f, { model: "sonnet" }));
    assert.equal(
      flagValue(
        readFileSync(join(f.logs, "reread-args"), "utf8").split("\n"),
        "--model",
      ),
      "sonnet",
    );
    assert.deepEqual(
      out,
      {
        action: "reread",
        ok: true,
        round: 1,
        session_id: "s-1",
        tree: out.tree,
        changed,
        issue_digest: AGREED_DIGEST,
        result: "reread",
        cost_usd: 0.3,
        duration_ms: 700,
      },
      label,
    );
    assert.equal(out.tree === before.implement.tree, !changed, label);
    const { rereads, ...rest } = launchRecord(worktreeOf(f)) as {
      rereads: Record<string, unknown>[];
    };
    assert.deepEqual(
      rest,
      { ...before, integration: { action: "reread", tree: out.tree } },
      label,
    );
    assert.ok(!Number.isNaN(Date.parse(String(rereads[0]?.at))), label);
    assert.deepEqual(
      rereads,
      [
        {
          round: 1,
          session_id: "s-1",
          tree: out.tree,
          changed,
          issue_digest: AGREED_DIGEST,
          reply: "reread",
          at: rereads[0].at,
        },
      ],
      label,
    );
  }
});

test("reread stops with nothing-to-reread and starts no claude when the session read the agreed version, also right after a reread", () => {
  const f = implemented();
  fakeRereader(f, REREAD_REPLY);
  assertStopped(reread(f), "nothing-to-reread");
  assert.equal(callCount(f, "reread"), 0);

  const g = agreedAfterChange();
  fakeRereader(g, REREAD_REPLY);
  assertSucceeded(reread(g));
  const before = launchFile(g);
  const out = assertStopped(reread(g), "nothing-to-reread");
  assert.equal(out.action, "reread");
  assert.equal(callCount(g, "reread"), 1);
  assert.equal(launchFile(g), before);
});

test("reread stops with requirements-changed and starts no claude when the Issue changed again after agree", () => {
  const f = agreedAfterChange();
  const before = launchFile(f);
  fakeGh(f, { ...CHANGED_BODY, body: "changed once more" });
  fakeRereader(f, REREAD_REPLY);
  const out = assertStopped(reread(f), "requirements-changed");
  assert.equal(
    out.detail,
    "The title, body, or state of Issue #42 of owner/repo changed after the agreed version was recorded.",
  );
  assert.equal(callCount(f, "reread"), 0);
  assertInvalidated(f, JSON.parse(before));
});

test("reread stops with not-prepared, not-implemented, issue-unreadable, child-failed, or not-done and leaves launch.json as it was", () => {
  const unprepared = fixture();
  fakeRereader(unprepared, REREAD_REPLY);
  assertStopped(
    run(unprepared, { action: "reread", worktree: unprepared.repo }),
    "not-prepared",
  );
  assert.equal(callCount(unprepared, "reread"), 0);

  const cases: [string, () => Fixture, string][] = [
    ["not-implemented", () => agreedAfterChange(prepared), REREAD_REPLY],
    [
      "issue-unreadable",
      () => {
        const f = agreedAfterChange();
        fakeGh(f, null);
        return f;
      },
      REREAD_REPLY,
    ],
    ["child-failed", agreedAfterChange, `${REREAD_REPLY}exit 3\n`],
    ["child-failed", agreedAfterChange, "echo 'not json'\n"],
    [
      "child-failed",
      agreedAfterChange,
      `echo '{"type":"result","result":"reread"}'\n`,
    ],
    ["not-done", agreedAfterChange, `rm -f CHANGE.md\n${REREAD_REPLY}`],
  ];
  for (const [reason, arrange, body] of cases) {
    const f = arrange();
    const before = launchFile(f);
    fakeRereader(f, body);
    const out = assertStopped(reread(f), reason);
    assert.equal(out.action, "reread", reason);
    if (reason === "not-done") {
      const { pending_turn, ...remaining } = JSON.parse(launchFile(f));
      assert.equal(pending_turn.round.action, "reread");
      assert.deepEqual(remaining, {
        ...JSON.parse(before),
        integration: { action: "reread", tree: out.tree },
      });
    } else assert.equal(launchFile(f), before, reason);
    if (reason === "not-done") {
      assert.deepEqual(Object.keys(out).sort(), [
        "action",
        "changed",
        "cost_usd",
        "detail",
        "duration_ms",
        "issue_digest",
        "next",
        "ok",
        "reason",
        "result",
        "round",
        "session_id",
        "tree",
      ]);
      assert.equal(out.changed, true);
      assert.equal(out.round, 1);
      assert.equal(out.issue_digest, AGREED_DIGEST);
    }
  }
});
