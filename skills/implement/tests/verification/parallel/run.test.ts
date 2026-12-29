import { setup, stubBun } from "../fixtures/setup.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { preparedAt } from "../../../scripts/launch/state.ts";
import { verify } from "../../../scripts/verification/independent.ts";
import {
  assertNoReview,
  assertStopped,
  assertSucceeded,
  commitToBase,
  moveBaseToParent,
  fakeGh,
  fakeRounds,
  fixture,
  git,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  roundCalls,
  run,
  sampleTest,
  useLaunchFixture,
  startIssue,
  worktreeOf,
  roundWorker,
} from "../../fixtures/launcher.ts";

import { launch, blocking, accepted } from "../fixtures/workers.ts";
useLaunchFixture();
for (const waiting of ["implement", "verify"]) {
  test(
    `while ${waiting} waits the other side can finish and both reach review once`,
    { timeout: 60000 },
    () => {
      const { f, root, roles } = launch({
        implement: [
          {
            ...IMPLEMENTED,
            files: { "package.json": "{}", "bun.lock": "{}" },
            reply: { session_id: "s-1", result: "finished-private-answer" },
          },
        ],
      });
      stubBun(
        f,
        `case "$1" in
 install|test)
  if [ ! -f "$LOGS/released" ]; then exit 1; fi
  if [ "$1" = install ] && [ -f CHANGE.md ] && [ ! -f .git/implementation.patch ]; then echo install >> "$LOGS/branch-done"; fi
  if [ "$1" = test ] && [ -f result.test.ts ] && [ ! -f CHANGE.md ]; then echo test >> "$LOGS/independent-run-done"; fi;;
esac`,
      );
      roundWorker(f, blocking(waiting));
      const outcome = run(f, ["resume", root], { LAUNCH_TEST_JOBS: "2" });
      assertSucceeded(outcome);
      const log = (name: string) =>
        readFileSync(join(f.logs, name), "utf8").trim();
      assert.equal(existsSync(join(f.logs, "branch-done")), false);
      assert.equal(log("independent-run-done"), "test");
      assert.notEqual(log("verify-cwd"), log("implement-cwd"));
      for (const side of ["verify", "implement"])
        assert.equal(log(side + "-head"), launchRecord(root).base);
      assert.doesNotMatch(
        log("verify-0-stdin"),
        /implement 0|finished-private-answer/,
      );
      assert.equal(
        readFileSync(join(root, "result.test.ts"), "utf8"),
        sampleTest("verify 0"),
      );
      assert.equal(
        readFileSync(join(root, "CHANGE.md"), "utf8"),
        "implement 0\n",
      );
      assert.equal(git(root, "status", "--porcelain"), "");
      assert.deepEqual(roles().sort(), [
        "implement",
        "independent",
        "self",
        "verify",
      ]);
      assert.ok(
        existsSync(join(f.logs, "released")),
        `the other worker did not finish while ${waiting} was waiting`,
      );
    },
  );
}

test("independent comparison edited during measurement cannot authorize integration", () => {
  const { f, start, roles, worktree } = setup({}, true);
  stubBun(
    f,
    'if [ "$1" = test ] && [ "$2" = ./result.test.ts ] && [ ! -f .git/implementation.patch ]; then echo altered > mutation.txt; fi',
  );
  const stop = assertStopped(start(), "verification-technical");
  assert.match(String(stop.detail), /Tests changed the copy/);
  assertNoReview(roles());
  assert.equal(existsSync(join(f.logs, "mapping-input")), false);
  assert.equal(launchRecord(worktree).integration, undefined);
});

test(
  "verification interruption retains the completed implementation across resume",
  { timeout: 60000 },
  () => {
    const files = { "result.test.ts": sampleTest("retry") };
    const reply = {
      session_id: "retry",
      result: JSON.stringify({
        expected: "observable outcome",
        conditions: [{ clause: "observable outcome", method: "test" }],
        findings: [],
      }),
    };
    const { f, root, roles, start } = launch({
      verify: [{ exit: 1 }, { files, reply }],
    });
    roundWorker(f, blocking("verify"));
    assertStopped(start(), "verification-failed", "report");
    assert.deepEqual(roles().sort(), ["implement", "verify"]);
    const change = () => readFileSync(join(root, "CHANGE.md"), "utf8");
    assert.equal(change(), "implement 0\n");
    assertSucceeded(run(f, ["resume", root]));
    assert.deepEqual(roles().sort(), [
      "implement",
      "independent",
      "self",
      "verify",
      "verify",
    ]);
    assert.equal(change(), "implement 0\n");
    assert.equal(
      readFileSync(join(root, "result.test.ts"), "utf8"),
      files["result.test.ts"],
    );
  },
);

for (const drift of ["A to B to A", "base only"]) {
  test(
    `late verification after ${drift} cannot replace current state`,
    { timeout: 60000 },
    async () => {
      const f = fixture();
      commitToBase(f, { "version.txt": "second" });
      const interrupt = (body: string) => {
        fakeGh(f, { ...ISSUE_REPLY, body });
        return startIssue(f);
      };
      fakeRounds(f, {
        verify: [{ exit: 1 }, { exit: 1 }, { exit: 1 }],
        implement: [IMPLEMENTED],
      });
      const body = ISSUE_REPLY.body;
      assertStopped(interrupt(body), "verification-failed", "report");
      const root = worktreeOf(f);
      const old = preparedAt(root)!;
      let snapshot: Record<string, unknown> | undefined;
      await verify(old, body, async (dir) => {
        writeFileSync(join(dir, "obsolete.test.ts"), sampleTest("obsolete"));
        if (drift === "base only") {
          moveBaseToParent(f);
          assert.notEqual(preparedAt(root)!.launch.base, old.launch.base);
        } else {
          assertStopped(
            interrupt(body + " changed"),
            "verification-failed",
            "report",
          );
          assertStopped(interrupt(body), "verification-failed", "report");
          assert.equal(
            roundCalls(f).filter((call) => call.role === "verify").length,
            3,
          );
        }
        if (drift !== "base only") {
          await verify(preparedAt(root)!, body, async (current) => {
            writeFileSync(
              join(current, "current.test.ts"),
              sampleTest("current"),
            );
            return {
              session_id: "current",
              result: JSON.stringify({
                expected: "current",
                conditions: [{ clause: "current", method: "test" }],
                findings: [],
              }),
            };
          });
        }
        snapshot = launchRecord(root);
        if (drift !== "base only")
          assert.partialDeepStrictEqual(snapshot.verification, {
            history: { original: { paths: ["current.test.ts"] } },
          });
        return {
          session_id: "obsolete",
          result: JSON.stringify({
            expected: "obsolete",
            conditions: [{ clause: "obsolete", method: "test" }],
            findings: [],
          }),
        };
      });
      const before = snapshot as Record<string, unknown> | undefined;
      assert.ok(before);
      const after = launchRecord(root);
      assert.equal(after.base, before.base);
      assert.deepEqual(after.verification, before.verification);
    },
  );
}

test(
  "neither reviewer starts while both edits to the same test await integration",
  { timeout: 60000 },
  () => {
    const files = { "result.test.ts": sampleTest("implementation") };
    const { root, start, roles } = launch({
      implement: [{ ...IMPLEMENTED, files }],
    });
    assertStopped(start(), "test-conflict");
    assert.deepEqual(roles().sort(), ["implement", "verify"]);
    const record = launchRecord(root).verification as {
      history: { original: { dir: string } };
    };
    assert.equal(
      readFileSync(join(record.history.original.dir, "result.test.ts"), "utf8"),
      sampleTest("verify 0"),
    );
    assert.equal(
      readFileSync(join(root, "result.test.ts"), "utf8"),
      files["result.test.ts"],
    );
  },
);

test("unread agreement, interrupted verification and blocked integration resume different work", () => {
  const unread = launch();
  fakeGh(unread.f, null);
  assertStopped(unread.start(), "issue-unreadable");
  assert.deepEqual(unread.roles(), []);
  const initial = existsSync(unread.root)
    ? launchRecord(unread.root)
    : undefined;
  fakeGh(unread.f, ISSUE_REPLY);
  assertSucceeded(
    initial ? run(unread.f, ["resume", unread.root]) : unread.start(),
  );
  assert.deepEqual(unread.roles().sort(), [
    "implement",
    "independent",
    "self",
    "verify",
  ]);

  const files = { "result.test.ts": sampleTest("retry") };
  const interrupted = launch({
    verify: [{ exit: 1 }, { files, reply: accepted("retry") }],
  });
  assertStopped(interrupted.start(), "verification-failed");
  const pending = launchRecord(interrupted.root);
  assert.notDeepEqual(pending.verification, initial?.verification);
  assertSucceeded(run(interrupted.f, ["resume", interrupted.root]));
  assert.deepEqual(interrupted.roles().sort(), [
    "implement",
    "independent",
    "self",
    "verify",
    "verify",
  ]);

  const blocked = launch({ implement: [{ ...IMPLEMENTED, files }] });
  assertStopped(blocked.start(), "test-conflict");
  const conflict = launchRecord(blocked.root);
  assert.match(
    (conflict.verification as { history: { original: { patch: string } } })
      .history.original.patch,
    /verify 0/,
  );
  assert.notDeepEqual(conflict.verification, pending.verification);
  assertStopped(run(blocked.f, ["resume", blocked.root]), "test-conflict");
  assert.deepEqual(blocked.roles().sort(), ["implement", "verify"]);
});
