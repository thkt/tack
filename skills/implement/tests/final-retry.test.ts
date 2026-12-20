/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assertStopped, assertSucceeded, fakeGh, ISSUE_REPLY, git, launchRecord, run, useLaunchFixture } from "./_launch-fixture.ts";
import { setup } from "./_verification.ts";

useLaunchFixture();

const timeout = () => {
  const { f, start, worktree, roles, resume } = setup({ continue: [{ reply: { session_id: "s-1", result: "unchanged" } }] }, true, ISSUE_REPLY.body, { ".gitignore": "node_modules\n" });
  const bun = join(f.bin, "bun");
  writeFileSync(bun, readFileSync(bun, "utf8").replace("exec ", `if [ "$1" = run ] && [ "$2" = check:feedback ]; then
  echo final >> "$LOGS/starts"
  case "$(cat "$LOGS/outcome")" in wait) sleep 10;; fail) exit 1;; esac
  exit 0
fi
if [ "$1" = test ]; then echo "$PWD $2" >> "$LOGS/starts"; fi
exec `));
  const outcome = (value: string) => writeFileSync(join(f.logs, "outcome"), value);
  outcome("wait");
  const env = { TEST_FINAL_LIMIT: "1" };
  assertStopped(start(env), "check-failed");
  const retry = (extra = {}) => run(f, ["resume", worktree, "--recover", "continue"], { ...env, ...extra });
  const starts = () => readFileSync(join(f.logs, "starts"), "utf8").trim().split("\n");
  return { f, worktree, roles, resume, retry, starts, outcome };
};

test("only explicit recovery repeats the final check on unchanged integration", () => {
  const { worktree, roles, retry, starts, outcome, resume } = timeout();
  const head = git(worktree, "rev-parse", "HEAD");
  const before = starts();
  assertStopped(resume(), "check-failed");
  assertStopped(retry(), "check-failed");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  outcome("pass");
  assertSucceeded(retry());
  assert.deepEqual(starts(), [...before, "final", "final"]);
  assert.ok(!roles().includes("continue"));
  assert.equal(git(worktree, "rev-parse", "HEAD^{tree}"), (launchRecord(worktree).integration as {tree:string}).tree);
});

test("a new test failure stops before commit and needs a repair", () => {
  const { worktree, retry, outcome, roles, resume } = timeout();
  const head = git(worktree, "rev-parse", "HEAD");
  outcome("fail");
  assertStopped(retry(), "check-failed");
  assertStopped(resume(), "check-failed");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.ok(!roles().includes("continue"));
  outcome("pass");
  assertSucceeded(retry());
  assert.ok(roles().includes("continue"));
});

test("untracked edits after timeout remain untouched at the same HEAD", () => {
  const { worktree, retry, outcome, roles } = timeout();
  const head = git(worktree, "rev-parse", "HEAD");
  outcome("pass");
  const path = join(worktree, "external");
  writeFileSync(path, "mine");
  assertStopped(retry(), "tree-changed");
  assert.equal(readFileSync(path, "utf8"), "mine");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.ok(!roles().includes("continue"));
});

for (const change of ["original.json", "integration.json", "dependency", "environment"]) {
  test("repeat integration after changed " + change, () => {
    const { worktree, retry, outcome, roles, starts } = timeout();
    const before = starts().length;
    const dir = (launchRecord(worktree).integration as { dir: string }).dir;
    if (change === "dependency") {
      mkdirSync(join(worktree, "node_modules"), { recursive: true });
      writeFileSync(join(worktree, "node_modules/extra.js"), "changed");
    } else if (change !== "environment") writeFileSync(join(dir, ".git", change), "{}");
    outcome("pass");
    assertSucceeded(retry(change === "environment" ? { NODE_ENV: "changed" } : {}));
    assert.ok(roles().includes("continue"));
    assert.ok(starts().length > before + 1);
    assert.notEqual((launchRecord(worktree).integration as { dir: string }).dir, dir);
  });
}

test("returning to the same agreement after drift cannot resume the timed out check", () => {
  const { f, worktree, retry, outcome, starts } = timeout();
  const before = starts();
  fakeGh(f, { ...ISSUE_REPLY, title: "B" });
  assertStopped(retry(), "requirements-changed");
  fakeGh(f, ISSUE_REPLY);
  outcome("pass");
  assert.notEqual(retry().status, 0);
  assert.equal(launchRecord(worktree).agreement_generation, 1);
  assert.deepEqual(starts(), before);
});
