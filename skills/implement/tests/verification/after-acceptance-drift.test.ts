import { pendingVerification } from "../../scripts/verification/independent.ts";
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
  replayFixture,
  launchRecord,
  roundCalls,
  useLaunchFixture,
  startIssue,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";
useLaunchFixture();
const accepted = replayFixture(() => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, CLEAN_RUN);
  assertSucceeded(startIssue(f));
  return f;
});

const changed = { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" };
test("observed drift after acceptance requires fresh verification even after reverting the Issue", () => {
  const f = accepted();
  const resume = () => run(f, ["resume", worktreeOf(f)]);
  const root = worktreeOf(f);
  const acceptedDigest = launchRecord(root).issue_digest;
  assert.ok(acceptedDigest);
  fakeGh(f, changed);
  assertStopped(resume(), "requirements-changed", "verify");
  assert.partialDeepStrictEqual(launchRecord(root).verification, {
    invalidated_digest: acceptedDigest,
  });
  fakeGh(f, ISSUE_REPLY);
  assertStopped(resume(), "verification-failed");
  assert.equal(
    roundCalls(f).filter((call) => call.role === "verify").length,
    2,
  );
});

test("returning to A after interrupted B cannot accept the earlier A review without verification", () => {
  const f = accepted();
  fakeRounds(f, { verify: [{}, { exit: 1 }, { exit: 1 }] });
  fakeGh(f, changed);
  assertStopped(startIssue(f), "verification-failed");
  fakeGh(f, ISSUE_REPLY);
  assertStopped(startIssue(f), "verification-failed");
  assert.equal(
    roundCalls(f).filter((call) => call.role === "verify").length,
    3,
  );
  assert.ok(pendingVerification(launchRecord(worktreeOf(f))));
});
