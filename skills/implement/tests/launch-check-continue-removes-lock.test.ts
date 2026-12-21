/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import {
  assertStopped,
  failedLockCheck,
  fakeContinuer,
  runLaunch,
  SESSION_REPLY,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("run preserves the failed check when its automatic continue removes the only lockfile change", () => {
  const { f, failure: failed } = failedLockCheck();
  fakeContinuer(f, "rm package-lock.json\n" + SESSION_REPLY);
  const first = assertStopped(runLaunch(f), "check-failed");
  assert.equal(first.detail, failed.detail);
  assert.deepEqual(
    (first.steps as Record<string, unknown>[]).map((step) => step.action),
    ["continue"],
  );
  const again = assertStopped(runLaunch(f), "check-failed");
  assert.equal(again.detail, failed.detail);
  assert.deepEqual(again.steps, []);
});
