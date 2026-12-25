import test from "node:test";
import assert from "node:assert/strict";
import {
  CLEAN_RUN,
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  assertSucceeded,
  run,
  moveBaseToParent,
  useLaunchFixture,
  startIssue,
  worktreeOf,
  commitToBase,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("an accepted verification cannot be reused against another comparison commit", () => {
  const f = fixture();
  commitToBase(f, { "base-version.txt": "second version" });
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, CLEAN_RUN);
  assertSucceeded(startIssue(f));
  moveBaseToParent(f);
  const result = run(f, ["resume", worktreeOf(f)]);
  assert.notEqual(
    result.status,
    0,
    "accepted verification for an obsolete base",
  );
});
