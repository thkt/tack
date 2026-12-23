import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  assertSucceeded,
  assertStopped,
  useLaunchFixture,
  startIssue,
  worktreeOf,
  launchRecord,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("returning to A after interrupted B cannot accept the earlier A review without verification", () => {
  const f = fixture();
  const start = (body: string) => {
    fakeGh(f, { ...ISSUE_REPLY, body });
    return startIssue(f);
  };
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
  assertSucceeded(start(ISSUE_REPLY.body));
  fakeRounds(f, { verify: [{}, { exit: 1 }, { exit: 1 }] });
  assertStopped(start(ISSUE_REPLY.body + " changed"), "verification-failed");
  const back = start(ISSUE_REPLY.body);
  const record = launchRecord(worktreeOf(f)).verification as { patch?: string };
  assert.ok(
    back.status !== 0 || record.patch,
    "accepted the old A review while the new verification handoff has no patch",
  );
});
