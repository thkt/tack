/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  assertStopped,
  failedLockCheck,
  continueWork,
  fakeContinuer,
  launchFile,
  runLaunch,
  SESSION_REPLY,
  SESSION_CHANGE,
  interceptGit,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("a transient gate lookup failure cannot release a pending failed continue", () => {
  const { f } = failedLockCheck();
  fakeContinuer(f, SESSION_CHANGE + SESSION_REPLY);
  const failure = assertStopped(continueWork(f), "check-failed");
  const before = launchFile(f);
  interceptGit(
    f,
    `if [ "$1" = rev-parse ] && [ "$2" = --show-toplevel ]; then
  echo lookup >> "$LOGS/gate-lookups"
  [ "$(wc -l < "$LOGS/gate-lookups")" -eq 4 ] && exit 1
fi`,
  );
  const again = assertStopped(runLaunch(f), "check-failed");
  assert.deepEqual(again.steps, []);
  assert.equal(again.detail, failure.detail);
  assert.equal(launchFile(f), before);
});

test("a transient reread failure must not release the recorded continue check stop", () => {
  const script = `
import { mock } from "bun:test";
import * as state from "../scripts/launch-state.ts";

const stored = {
  provider: "claude",
  implement: { session_id: "s", at: "now", issue_digest: "d" },
  checks: [{ n: 2, outcome: "failed", action: "continue", exit_code: 2, log_tail: "oops" }],
};
const prepared = { stored, launch: { issue_digest: "d" }, gate: { root: ".", dir: "." }, launchPath: "launch.json" };
let reads = 0;
const original = { ...state };
mock.module("../scripts/launch-state.ts", () => ({
  ...original,
  preparedAt: () => ++reads === 3 ? null : prepared,
  implementedAt: () => ({ reason: "reached-child-gate", detail: "continue entered" }),
}));
const { runRounds } = await import("../scripts/rounds.ts");
const result = await runRounds({ worktree: ".", provider: "claude" });
console.log(JSON.stringify(result));
`;
  const child = spawnSync(process.execPath, ["-e", script], {
    cwd: new URL(".", import.meta.url),
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.reason, "check-failed");
  assert.deepEqual(result.steps, []);
});
