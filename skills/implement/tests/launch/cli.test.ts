import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import {
  git,
  fixture,
  run,
  assertStopped,
  worktreeOf,
  prepared,
  fakeImplementer,
  implementCalls,
  type Fixture,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import { HELD_CALLS } from "../fixtures/process.ts";

useLaunchFixture();

function assertUsageErrors(f: Fixture, calls: string[][]) {
  for (const args of calls) {
    const result = run(f, args);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.match(result.stderr, /^usage: /, args.join(" "));
  }
}

test("a call the script cannot read prints the usage and nothing on stdout, and exits 2", () => {
  const f = fixture();
  const w = worktreeOf(f);
  const calls = [
    [],
    ["start"],
    ["start", "x"],
    ["start", "42", "--repo", ""],
    ["prepare", "--repo", w, "--issue", "42"],
    ["publish", "--worktree", w, "--body-digest", "a".repeat(64)],
    ["resume"],
    ["resume", "relative"],
    ["resume", w, "--worktree", w],
    ["resume", w, "--publish", "a".repeat(63)],
    ["resume", w, "--verify", "x"],
    ["resume", w, "--inspect", "unknown"],
    ["resume", w, "--allow-publish"],
    ["resume", w, "--agree", "a".repeat(64), "--unknown", "value"],
  ];
  assertUsageErrors(f, calls);
  assert.ok(!existsSync(worktreeOf(f)));
});

test("invalid recovery choices cannot reset a session", () => {
  const f = prepared();
  const w = worktreeOf(f);
  const calls = [
    ["resume", w, "--recover", "fresh", "--recover", "fresh"],
    ["resume", w, "--fresh"],
    ["resume", w, "--recover", "__proto__"],
    ["resume", w, "--recover", "fresh", "--agree", "a".repeat(64)],
  ];
  fakeImplementer(f, []);
  assertUsageErrors(f, calls);
  assert.deepEqual(implementCalls(f), []);
  assert.ok(run(f, []).stderr.includes("--recover "));
});

test("an action on a repo with no record directory stops with not-prepared and creates no directory", () => {
  const f = fixture();
  const gateDir = git(
    f.repo,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "agent-gate",
  );
  for (const action of HELD_CALLS) {
    if (action === "run") continue;
    assertStopped(run(f, { action, worktree: f.repo }), "not-prepared");
  }
  assert.ok(!existsSync(gateDir));
});
