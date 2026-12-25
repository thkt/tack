import test from "node:test";
import assert from "node:assert/strict";
import {
  CLEAN_RUN,
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  assertSucceeded,
  assertStopped,
  run,
  roundCalls,
  useLaunchFixture,
  startIssue,
  worktreeOf,
} from "./_launch-fixture.ts";
useLaunchFixture();
for (const [name, suffix, message] of [
  [
    "observed drift after acceptance invalidates the earlier verification",
    " B",
    "accepted A again without fresh verification",
  ],
  [
    "drift observed after a completed review invalidates the previous verification",
    " changed",
    "old verification was accepted after observed issue drift",
  ],
]) {
  test(name, () => {
    const f = fixture();
    fakeGh(f, ISSUE_REPLY);
    fakeRounds(f, CLEAN_RUN);
    assertSucceeded(startIssue(f));
    const resume = () => run(f, ["resume", worktreeOf(f)]);
    fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + suffix });
    assertStopped(resume(), "requirements-changed");
    fakeGh(f, ISSUE_REPLY);
    const back = resume();
    assert.ok(
      back.status !== 0 ||
        roundCalls(f).filter((x) => x.role === "verify").length > 1,
      message,
    );
  });
}
