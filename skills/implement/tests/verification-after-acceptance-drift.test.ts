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
  roundCalls,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("observed drift after acceptance invalidates the earlier verification", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertSucceeded(run(f, (plan.next as { args: string[] }).args));
  const resume = () => run(f, ["resume", worktreeOf(f)]);
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " B" });
  assertStopped(resume(), "requirements-changed");
  fakeGh(f, ISSUE_REPLY);
  const back = resume();
  assert.ok(
    back.status !== 0 ||
      roundCalls(f).filter((x) => x.role === "verify").length > 1,
    "accepted A again without fresh verification",
  );
});
