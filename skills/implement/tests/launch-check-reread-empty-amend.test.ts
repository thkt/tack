/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  agreedAfterChange,
  assertStopped,
  commitToBase,
  fakeClaude,
  fakeRepairer,
  fakeRereader,
  fakeReviewer,
  fixture,
  implementAt,
  prepare,
  REJECTED,
  repair,
  REPAIR_REPLY,
  REREAD_REPLY,
  review,
  runLaunch,
  SESSION_REPLY,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("reread removing the only committed lockfile change after a failed repair preserves the check stop", () => {
  const f = fixture();
  commitToBase(f, { "package.json": JSON.stringify({ scripts: { "check:feedback": "echo checked" } }) });
  writeFileSync(join(f.bin, "npm"), "#!/bin/sh\ngrep -q broken package-lock.json && exit 3\nexit 0\n", { mode: 0o755 });
  assert.equal(prepare(f).status, 0);
  fakeClaude(f, "echo '{}' > package-lock.json\n" + SESSION_REPLY);
  assert.equal(implementAt(f).status, 0);
  fakeReviewer(f, REJECTED);
  assert.equal(review(f).status, 0);
  fakeRepairer(f, "echo broken > package-lock.json\n" + REPAIR_REPLY);
  const failed = assertStopped(repair(f), "check-failed");
  agreedAfterChange(() => f);
  fakeRereader(f, "rm package-lock.json\n" + REREAD_REPLY);
  const first = assertStopped(runLaunch(f), "check-failed");
  assert.equal(first.detail, failed.detail);
  assert.deepEqual((first.steps as Record<string, unknown>[]).map((step) => step.action), ["reread"]);
  const again = assertStopped(runLaunch(f), "check-failed");
  assert.equal(again.detail, failed.detail);
  assert.deepEqual(again.steps, []);
});
