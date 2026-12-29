import assert from "node:assert/strict";
import test from "node:test";
import {
  assertStopped,
  callCount,
  failedLockCheck,
  continueWork,
  fakeContinuer,
  launchFile,
  runLaunch,
  SESSION_CHANGE,
  interceptGit,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import { logLines } from "../fixtures/command.ts";

useLaunchFixture();

test("run stops before starting the child if the check disappears while preparing continue", () => {
  const { f, failure } = failedLockCheck(SESSION_CHANGE);
  const before = launchFile(f);
  fakeContinuer(f, "echo child-started >&2\nexit 7\n");
  interceptGit(
    f,
    `if [ "$1" = status ] && [ "$2" = --porcelain ] && [ -f package-lock.json ]; then
  mv package-lock.json "$LOGS/removed-lockfile"
fi`,
  );
  const out = assertStopped(runLaunch(f), "check-failed");
  assert.deepEqual(logLines(f, "removed-lockfile"), ["{}"]);
  assert.equal(callCount(f, "continue"), 0);
  assert.equal(out.detail, failure.detail);
  assert.deepEqual(out.steps, []);
  assert.equal(launchFile(f), before);
  const direct = assertStopped(continueWork(f), "child-failed");
  assert.equal(callCount(f, "continue"), 1);
  assert.match(String(direct.detail), /child-started/);
});
