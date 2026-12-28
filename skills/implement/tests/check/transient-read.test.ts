import assert from "node:assert/strict";
import test from "node:test";
import {
  assertStopped,
  callCount,
  logLines,
  failedLockCheck,
  continueWork,
  fakeContinuer,
  launchFile,
  runLaunch,
  SESSION_REPLY,
  SESSION_CHANGE,
  interceptGit,
  useLaunchFixture,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

test("a transient gate lookup failure cannot release a pending failed continue", () => {
  const { f } = failedLockCheck();
  fakeContinuer(f, SESSION_CHANGE + SESSION_REPLY);
  const failure = assertStopped(continueWork(f), "check-failed");
  const before = launchFile(f);
  interceptGit(
    f,
    `if [ "$1" = rev-parse ] && [ "$2" = --show-toplevel ]; then
  if [ ! -f "$LOGS/lookup-failed" ]; then
    echo failed > "$LOGS/lookup-failed"
    exit 1
  fi
fi`,
  );
  const again = assertStopped(runLaunch(f), "check-failed");
  assert.deepEqual(logLines(f, "lookup-failed"), ["failed"]);
  assert.equal(callCount(f, "continue"), 1);
  assert.deepEqual(again.steps, []);
  assert.equal(again.detail, failure.detail);
  assert.equal(launchFile(f), before);
});
