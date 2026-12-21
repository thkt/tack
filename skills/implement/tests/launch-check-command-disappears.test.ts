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
  SESSION_CHANGE,
  interceptGit,
  useLaunchFixture,
} from "./_launch-fixture.ts";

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
  assert.equal(out.detail, failure.detail);
  assert.deepEqual(out.steps, []);
  assert.equal(launchFile(f), before);
  const direct = assertStopped(continueWork(f), "child-failed");
  assert.match(String(direct.detail), /child-started/);
});

test("run does not start a child after discovering the check command has disappeared", () => {
  const script = `
import { mock } from "bun:test";
import assert from "node:assert/strict";
import * as gate from "../../_lib/gate_record.ts";
import * as state from "../scripts/launch-state.ts";
import * as checks from "../scripts/check.ts";
import * as claude from "../scripts/claude-child.ts";
mock.module("../../_lib/gate_record.ts", () => ({ ...gate, treeHash: () => "t" }));
mock.module("../scripts/claude-child.ts", () => ({
  ...claude,
  runClaudeOnce: async () => ({ stdout: "", stderr: "entered child", status: 1, durationMs: 1 }),
}));
const stored = {
  provider: "claude",
  implement: { session_id: "s", at: "now", issue_digest: "d" },
  checks: [{ n: 1, outcome: "failed", action: "implement", exit_code: 3, log_tail: "oops" }],
};
const prepared = {
  stored,
  launch: { issue: 144, repository: "thkt/tack", base: "abc", issue_digest: "d" },
  gate: { root: ".", dir: "." },
  launchPath: "launch.json",
  implemented: "s",
};
mock.module("../scripts/launch-state.ts", () => ({
  ...state,
  preparedAt: () => prepared,
  implementedAt: () => prepared,
  uncommittedOf: () => " M README.md",
  worktreeStateOf: () => ({ done: false, detail: "dirty" }),
  agreedIssueOf: () => ({ found: { title: "[Feature] Example", body: "body" } }),
}));
let reads = 0;
mock.module("../scripts/check.ts", () => ({
  ...checks,
  checkCommandOf: () => ++reads === 1 ? ["npm", "run", "check:feedback"] : null,
}));
const { runRounds } = await import("../scripts/rounds.ts");
const result = await runRounds({ worktree: ".", provider: "claude" });
assert.equal(result.reason, "check-failed");
assert.equal(result.detail, checks.checkFailure(".", stored.checks[0]).detail);
`;
  const child = spawnSync(process.execPath, ["-e", script], {
    cwd: new URL(".", import.meta.url),
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stderr);
});
