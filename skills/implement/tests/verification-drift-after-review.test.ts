import test from "node:test";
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
  run,
  worktreeOf,
  roundCalls,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("drift observed after a completed review invalidates the previous verification", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertSucceeded(run(f, (plan.next as { args: string[] }).args));
  const resume = () => run(f, ["resume", worktreeOf(f)]);
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" });
  assertStopped(resume(), "requirements-changed");
  fakeGh(f, ISSUE_REPLY);
  const result = resume();
  assert.ok(
    result.status !== 0 ||
      roundCalls(f).filter((c) => c.role === "verify").length > 1,
    "old verification was accepted after observed issue drift",
  );
});
