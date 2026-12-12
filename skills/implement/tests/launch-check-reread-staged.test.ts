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
  fakeRereader,
  fixture,
  implementAt,
  prepare,
  REREAD_REPLY,
  runLaunch,
  SESSION_REPLY,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("reread removing a staged lockfile preserves the check failure without attempting an empty commit", () => {
  const f = fixture();
  commitToBase(f, { "package.json": JSON.stringify({ scripts: { "check:feedback": "exit 3" } }) });
  writeFileSync(join(f.bin, "npm"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  assert.equal(prepare(f).status, 0);
  fakeClaude(f, "echo '{}' > package-lock.json\ngit add package-lock.json\n" + SESSION_REPLY);
  const failed = assertStopped(implementAt(f), "check-failed");
  agreedAfterChange(() => f);
  fakeRereader(f, "rm package-lock.json\n" + REREAD_REPLY);
  const first = assertStopped(runLaunch(f), "check-failed");
  assert.equal(first.detail, failed.detail);
  assert.deepEqual((first.steps as Record<string, unknown>[]).map((step) => step.action), ["reread"]);
  const again = assertStopped(runLaunch(f), "check-failed");
  assert.equal(again.detail, failed.detail);
  assert.deepEqual(again.steps, []);
});
