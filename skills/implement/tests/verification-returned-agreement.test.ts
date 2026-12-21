import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  run,
  assertSucceeded,
  assertStopped,
  useLaunchFixture,
  worktreeOf,
  launchRecord,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("returning to A after interrupted B cannot accept the earlier A review without verification", () => {
  const f = fixture();
  const start = (body: string) => {
    fakeGh(f, { ...ISSUE_REPLY, body });
    const plan = assertSucceeded(
      run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
    );
    return run(f, (plan.next as { args: string[] }).args);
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
