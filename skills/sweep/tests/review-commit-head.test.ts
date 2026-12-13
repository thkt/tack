/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

function stoppedCommit(f: ReturnType<typeof setupPush>, hook: string, command: string, branch: string) {
  writeFileSync(join(f.source, ".git/hooks", hook), `#!/bin/sh\necho hook-diagnostic >&2\n${command}\n`, { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.ok, false);
  assert.equal(reply.stage, "commit");
  assert.equal(reply.reason, "commit-failed");
  assert.equal(f.git("branch", "--show-current"), branch);
  assert.equal(reply.branch, branch);
  assert.equal(reply.worktree, f.cwd);
  assert.ok(reply.status.includes(branch), reply.status);
  assert.match(reply.detail, /hook-diagnostic/);
  const diagnostic = hook === "post-commit" ? reply.detail.split("hook-diagnostic")[0] : reply.detail;
  assert.ok(diagnostic.includes(f.branch), reply.detail);
  assert.ok(diagnostic.includes(branch), reply.detail);
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.equal(f.remote("rev-parse", "main"), f.base);
  if (branch !== "main") assert.equal(f.remote("branch", "--list", branch), "");
  if (hook === "post-commit") assert.ok(diagnostic.includes(f.git("rev-parse", "--short", "HEAD")), reply.detail);
  return reply;
}

for (const hook of ["pre-commit", "post-commit"]) {
  test(`a ${hook} switch to main cannot redirect the commit`, (t) => {
    const f = setupPush(t);
    const reply = stoppedCommit(f, hook, "git symbolic-ref HEAD refs/heads/main", "main");
    assert.equal(f.git("rev-parse", "refs/heads/main"), f.base);
    if (hook === "post-commit") {
      assert.equal(reply.commit, f.git("rev-parse", "refs/heads/" + f.branch));
      assert.notEqual(reply.commit, f.base);
    } else {
      assert.equal(reply.commit, undefined);
    }
  });
}

test("a post-commit switch to a new branch at the same commit reports the hook output", (t) => {
  const f = setupPush(t);
  const reply = stoppedCommit(f, "post-commit", "git switch -q -c other-branch", "other-branch");
  assert.equal(reply.commit, f.git("rev-parse", "HEAD"));
  assert.equal(reply.commit, f.git("rev-parse", f.branch));
});

for (const original of ["missing", "BASE", "HEAD"]) {
  test(`a post-commit rename reports the actual branch and commit when the old ref is ${original}`, (t) => {
    const f = setupPush(t);
    const recreate = original === "missing" ? "" : ` && git branch ${f.branch} ${original === "BASE" ? f.base : "HEAD"}`;
    const reply = stoppedCommit(f, "post-commit", "git branch -m renamed-after-commit" + recreate, "renamed-after-commit");
    assert.equal(reply.commit, f.git("rev-parse", "HEAD"));
    assert.equal(f.git("rev-parse", "HEAD^"), f.base);
    const old = f.git("for-each-ref", "--format=%(objectname)", "refs/heads/" + f.branch);
    assert.equal(old, original === "missing" ? "" : original === "BASE" ? f.base : reply.commit);
  });
}
