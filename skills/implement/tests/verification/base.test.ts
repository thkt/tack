import { acceptedDraft } from "../../scripts/verification/independent.ts";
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
  moveBaseToParent,
  launchRecord,
  useLaunchFixture,
  startIssue,
  worktreeOf,
  commitToBase,
} from "../fixtures/launcher.ts";
useLaunchFixture();
test("an accepted verification cannot be reused against another comparison commit", () => {
  const f = fixture();
  commitToBase(f, { "base-version.txt": "second version" });
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, CLEAN_RUN);
  assertSucceeded(startIssue(f));
  const accepted = launchRecord(worktreeOf(f));
  assert.ok(acceptedDraft(accepted));
  const base = moveBaseToParent(f);
  assert.equal(acceptedDraft({ ...accepted, base }), null);
  assert.equal(acceptedDraft(launchRecord(worktreeOf(f))), null);
  const result = run(f, ["resume", worktreeOf(f)]);
  const stop = assertStopped(result, "review-inconsistent", "ask");
  assert.match(String(stop.detail), /Invalid evidence.*review round 1/);
});
