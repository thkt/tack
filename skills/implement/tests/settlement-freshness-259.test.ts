/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assertStopped, assertSucceeded, commitToBase, fakeClaude, fixture, git, implementAt, interceptGit, launchRecord, prepare, SESSION_CHANGE, SESSION_REPLY, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";

import { preparedAt } from "../scripts/launch-state.ts";
import { nextOf } from "../scripts/rounds.ts";

useLaunchFixture();

for (const when of ["unchanged", "during-check", "before-commit"]) {
  test(`259 settlement binds success to the checked tree: ${when}`, { timeout: 120_000 }, () => {
    const f = fixture();
    commitToBase(f, {
      "package.json": JSON.stringify({ scripts: { "check:feedback": "echo checked" } }),
      "package-lock.json": "{}\n",
      "259-safe.txt": "safe0000",
    });
    const editor = join(f.logs, "259-editor.ts");
    writeFileSync(editor, `import {statSync,writeFileSync,utimesSync} from 'node:fs';
const path='259-safe.txt';const stat=statSync(path);writeFileSync(path,'safe1111');utimesSync(path,stat.atime,stat.mtime);`);
    const checker = join(f.logs, "259-checker.ts");
    writeFileSync(checker, `import {spawnSync} from 'node:child_process';import {writeFileSync} from 'node:fs';
if (${JSON.stringify(when)}==='during-check') {const ran=spawnSync(process.execPath,[${JSON.stringify(editor)}],{stdio:'inherit'});if(ran.status!==0)process.exit(1);}
writeFileSync(${JSON.stringify(join(f.logs, "259-check-finished"))},'finished');`);
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    writeFileSync(join(f.bin, "npm"), `#!/bin/sh\n[ "$1" = ci ] && exit 0\nexec ${quote(process.execPath)} ${quote(checker)}\n`, { mode: 0o755 });
    assert.equal(prepare(f).status, 0);
    const root = worktreeOf(f);
    utimesSync(join(root, "259-safe.txt"), 1_700_000_000, 1_700_000_000);
    const head = git(root, "rev-parse", "HEAD");
    const staged = git(root, "write-tree");
    const mtime = statSync(join(root, "259-safe.txt")).mtimeMs;
    fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
    if (when === "before-commit") interceptGit(f, `if [ "$1" = status ] && [ -f "$LOGS/259-check-finished" ] && [ ! -f "$LOGS/259-edited" ]; then
  touch "$LOGS/259-edited"
  ${quote(process.execPath)} ${quote(editor)}
fi`);
    const result = implementAt(f);
    if (when === "unchanged") {
      assertSucceeded(result);
      assert.notEqual(git(root, "rev-parse", "HEAD"), head);
      return;
    }
    const stored = launchRecord(root);
    assert.equal(result.status, 1, JSON.stringify({ result: JSON.parse(result.stdout), checks: stored.checks }));
    assertStopped(result, "tree-changed");
    assert.equal(git(root, "rev-parse", "HEAD"), head);
    assert.equal(git(root, "write-tree"), staged);
    assert.equal(readFileSync(join(root, "259-safe.txt"), "utf8"), "safe1111");
    assert.equal(statSync(join(root, "259-safe.txt")).mtimeMs, mtime);
    assert.ok(!stored.reviews);
    const next = nextOf(root, preparedAt(root), true, false);
    assert.equal(next.kind, "call");
    assert.equal("action" in next && next.action, "continue");
    if (when === "during-check") {
      const checks = stored.checks as { outcome: string; exit_code: number; log_tail: string }[];
      assert.equal(checks.at(-1)?.outcome, "failed");
      assert.equal(checks.at(-1)?.exit_code, 0);
      assert.match(checks.at(-1)?.log_tail ?? "", /changed during the check/);
    }
  });
}

for (const stop of ["late edit", "hook rejection"]) test(`partial index survives ${stop} after staging`, { timeout: 120_000 }, () => {
  const f = fixture();
  commitToBase(f, { "partial.txt": "base" });
  assert.equal(prepare(f).status, 0);
  const root = worktreeOf(f);
  const file = join(root, "partial.txt");
  writeFileSync(file, "part");
  git(root, "add", "partial.txt");
  writeFileSync(file, "work");
  utimesSync(file, 1_700_000_000, 1_700_000_000);
  const index = git(root, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const before = readFileSync(index);
  const head = git(root, "rev-parse", "HEAD");
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  if (stop === "hook rejection") {
    const hook = git(root, "rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  } else interceptGit(f, `if [ "$1" = write-tree ] && [ "$GIT_INDEX_FILE" = "${index}.lock" ]; then
  printf late > partial.txt
fi`);
  assertStopped(implementAt(f), stop === "hook rejection" ? "commit-failed" : "tree-changed");
  assert.equal(git(root, "rev-parse", "HEAD"), head);
  assert.deepEqual(readFileSync(index), before);
  assert.equal(git(root, "show", ":partial.txt"), "part");
  assert.equal(readFileSync(file, "utf8"), stop === "hook rejection" ? "work" : "late");
  assert.ok(!launchRecord(root).reviews);
});

test("a missing skip-worktree path cannot become a committed deletion", { timeout: 120_000 }, () => {
  const f = fixture();
  commitToBase(f, { "large.txt": "tracked" });
  assert.equal(prepare(f).status, 0);
  const root = worktreeOf(f);
  git(root, "update-index", "--skip-worktree", "large.txt");
  rmSync(join(root, "large.txt"));
  const index = git(root, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const before = readFileSync(index);
  const head = git(root, "rev-parse", "HEAD");
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertStopped(implementAt(f), "tree-changed");
  assert.equal(git(root, "rev-parse", "HEAD"), head);
  assert.deepEqual(readFileSync(index), before);
  assert.equal(git(root, "show", ":large.txt"), "tracked");
  assert.ok(!launchRecord(root).reviews);
});
