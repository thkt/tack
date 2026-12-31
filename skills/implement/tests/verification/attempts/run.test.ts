import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { preparedAt } from "../../../scripts/launch/state.ts";
import { verify } from "../../../scripts/verification/independent.ts";
import {
  assertStopped,
  assertSucceeded,
  commitToBase,
  moveBaseToParent,
  fakeGh,
  fakeRounds,
  fixture,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  roundCalls,
  run,
  sampleTest,
  useLaunchFixture,
  startIssue,
  worktreeOf,
} from "../../fixtures/launcher.ts";

import { launch, accepted } from "../fixtures/workers.ts";
useLaunchFixture();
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
        implement: [IMPLEMENTED, IMPLEMENTED, IMPLEMENTED],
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
  assertStopped(blocked.start(), "verification-failed");
  const conflict = launchRecord(blocked.root);
  assert.match(
    (conflict.verification as { history: { original: { patch: string } } })
      .history.original.patch,
    /verify 0/,
  );
  assert.notDeepEqual(conflict.verification, pending.verification);
  assertStopped(
    run(blocked.f, ["resume", blocked.root]),
    "verification-failed",
  );
  assert.deepEqual(blocked.roles().sort(), ["implement", "verify"]);
});
