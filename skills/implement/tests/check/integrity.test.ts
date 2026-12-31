import assert from "node:assert/strict";
import {
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  implementAndFinalize,
  acceptAndFinalize,
  continueWork,
  stepPlan,
  assertStopped,
  assertSucceeded,
  commitToBase,
  fakeClaude,
  fixture,
  git,
  implementAt,
  interceptGit,
  launchRecord,
  prepare,
  run,
  SESSION_CHANGE,
  SESSION_REPLY,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/launcher.ts";

import { stageTimingOf } from "../../scripts/timing.ts";
import { treeHash } from "../../../_lib/gate.ts";
import { commitAll, headOf } from "../../scripts/launch/commit.ts";
import { preparedAt } from "../../scripts/launch/state.ts";

useLaunchFixture();

for (const when of ["unchanged", "during-check", "before-commit"]) {
  test(
    `commit requires the checked tree: ${when}`,
    { timeout: 120_000 },
    () => {
      const f = fixture();
      commitToBase(f, {
        "package.json": JSON.stringify({
          scripts: { "check:feedback": "echo checked" },
        }),
        "package-lock.json": "{}\n",
        "safe.txt": "safe0000",
      });
      const editor = join(f.logs, "editor.ts");
      writeFileSync(
        editor,
        `import {statSync,writeFileSync,utimesSync} from 'node:fs';
const path='safe.txt';const stat=statSync(path);writeFileSync(path,'safe1111');utimesSync(path,stat.atime,stat.mtime);`,
      );
      const checker = join(f.logs, "checker.ts");
      writeFileSync(
        checker,
        `import {spawnSync} from 'node:child_process';import {writeFileSync} from 'node:fs';
if (${JSON.stringify(when)}==='during-check') {const ran=spawnSync(process.execPath,[${JSON.stringify(editor)}],{stdio:'inherit'});if(ran.status!==0)process.exit(1);}
writeFileSync(${JSON.stringify(join(f.logs, "check-finished"))},'finished');`,
      );
      const quote = (value: string) =>
        "'" + value.replaceAll("'", "'\\''") + "'";
      writeFileSync(
        join(f.bin, "npm"),
        `#!/bin/sh\n[ "$1" = ci ] && exit 0\nexec ${quote(process.execPath)} ${quote(checker)}\n`,
        { mode: 0o755 },
      );
      assertSucceeded(prepare(f));
      const root = worktreeOf(f);
      utimesSync(join(root, "safe.txt"), 1_700_000_000, 1_700_000_000);
      const head = git(root, "rev-parse", "HEAD");
      const staged = git(root, "write-tree");
      const mtime = statSync(join(root, "safe.txt")).mtimeMs;
      fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
      if (when === "before-commit")
        interceptGit(
          f,
          `if [ "$1" = status ] && [ -f "$LOGS/check-finished" ] && [ ! -f "$LOGS/edited" ]; then
  touch "$LOGS/edited"
  ${quote(process.execPath)} ${quote(editor)}
fi`,
        );
      const result = implementAndFinalize(f);
      const timing = stageTimingOf(preparedAt(root)!.gate.dir).stage_timing;
      assert.deepEqual(
        timing.history
          .filter((row) => row.stage === "final-check")
          .map((row) => row.status),
        [when === "during-check" ? "failed" : "passed"],
      );
      if (when === "unchanged") {
        assertSucceeded(result);
        assert.notEqual(git(root, "rev-parse", "HEAD"), head);
        return;
      }
      const stored = launchRecord(root);
      assertStopped(result, "tree-changed");
      assert.equal(git(root, "rev-parse", "HEAD"), head);
      assert.equal(git(root, "write-tree"), staged);
      assert.equal(readFileSync(join(root, "safe.txt"), "utf8"), "safe1111");
      assert.equal(statSync(join(root, "safe.txt")).mtimeMs, mtime);
      assert.equal((stored.reviews as unknown[]).length, 1);
      const next = stepPlan(f, true);
      if (when === "during-check") {
        assert.equal(next.kind, "stop");
        assert.equal("reason" in next && next.reason, "check-failed");
      } else {
        assert.equal(next.kind, "call");
        assert.equal("action" in next && next.action, "continue");
      }
      if (when === "during-check") {
        const checks = stored.checks as {
          outcome: string;
          exit_code: number;
          log_tail: string;
        }[];
        assert.equal(checks.at(-1)?.outcome, "failed");
        assert.equal(checks.at(-1)?.exit_code, 0);
        assert.match(checks.at(-1)?.log_tail ?? "", /changed during the check/);
      }
    },
  );
}

for (const [stop, command, reason] of [
  ["late edit", null, "tree-changed"],
  ["hook rejection", "exit 1", "commit-failed"],
  [
    "hook clearing Git variables",
    "unset $(git rev-parse --local-env-vars)\ngit add partial.txt",
    "commit-failed",
  ],
  [
    "hook staging unchecked content",
    "printf unchecked > CHANGE.md\ngit add CHANGE.md",
    "tree-changed",
  ],
  [
    "hook staging unchecked content only in the index",
    'git update-index --cacheinfo 100644,"$(printf unchecked | git hash-object -w --stdin)",CHANGE.md',
    "tree-changed",
  ],
] as const)
  test(
    `partial index survives ${stop} after staging`,
    { timeout: 120_000 },
    () => {
      const f = fixture();
      commitToBase(f, { "partial.txt": "base" });
      assertSucceeded(prepare(f));
      const root = worktreeOf(f);
      fakeClaude(f, SESSION_REPLY);
      assertStopped(implementAt(f), "not-done");
      const file = join(root, "partial.txt");
      writeFileSync(file, "part");
      git(root, "add", "partial.txt");
      writeFileSync(file, "work");
      utimesSync(file, 1_700_000_000, 1_700_000_000);
      const index = git(
        root,
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index",
      );
      const before = readFileSync(index);
      const head = git(root, "rev-parse", "HEAD");
      fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
      if (command) {
        const hook = git(
          root,
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          "hooks/pre-commit",
        );
        writeFileSync(hook, `#!/bin/sh\n${command}\n`, { mode: 0o755 });
      } else
        interceptGit(
          f,
          `if [ "$1" = write-tree ] && [ "$GIT_INDEX_FILE" = "${index}.lock" ]; then
  printf late > partial.txt
fi`,
        );
      assertSucceeded(continueWork(f));
      assertStopped(acceptAndFinalize(f), reason);
      assert.equal(git(root, "rev-parse", "HEAD"), head);
      assert.deepEqual(readFileSync(index), before);
      assert.equal(git(root, "show", ":partial.txt"), "part");
      assert.equal(readFileSync(file, "utf8"), command ? "work" : "late");
      assert.equal((launchRecord(root).reviews as unknown[]).length, 1);
    },
  );

test(
  "a missing skip-worktree path cannot become a committed deletion",
  { timeout: 120_000 },
  () => {
    const f = fixture();
    commitToBase(f, { "large.txt": "tracked" });
    assertSucceeded(prepare(f));
    const root = worktreeOf(f);
    fakeClaude(f, SESSION_REPLY);
    assertStopped(implementAt(f), "not-done");
    git(root, "update-index", "--skip-worktree", "large.txt");
    rmSync(join(root, "large.txt"));
    const index = git(
      root,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    );
    const before = readFileSync(index);
    const head = git(root, "rev-parse", "HEAD");
    fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
    assertSucceeded(continueWork(f));
    assertStopped(acceptAndFinalize(f), "tree-changed");
    assert.equal(git(root, "rev-parse", "HEAD"), head);
    assert.deepEqual(readFileSync(index), before);
    assert.equal(git(root, "show", ":large.txt"), "tracked");
    assert.equal((launchRecord(root).reviews as unknown[]).length, 1);
  },
);

for (const mode of ["kept", "cleared", "cleared on staged retry"]) {
  test(`pre-commit can stage checked content with Git environment ${mode}`, () => {
    const f = fixture();
    assertSucceeded(prepare(f));
    const root = worktreeOf(f);
    const hook = git(
      root,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "hooks/pre-commit",
    );
    fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
    if (mode === "cleared on staged retry") {
      writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      assertStopped(implementAndFinalize(f), "commit-failed");
      assert.equal(git(root, "show", ":CHANGE.md"), "change");
    }
    writeFileSync(
      hook,
      `#!/bin/sh
set -e
${mode === "kept" ? "" : "unset $(git rev-parse --local-env-vars)"}
git add CHANGE.md
echo ran > "$LOGS/hook-ran"
`,
      { mode: 0o755 },
    );
    if (mode === "cleared on staged retry") {
      fakeClaude(f, SESSION_REPLY);
      const resumed = run(f, { action: "run", worktree: root });
      assert.notEqual(
        JSON.parse(resumed.stdout).reason,
        "commit-failed",
        resumed.stdout,
      );
    } else assertSucceeded(implementAndFinalize(f));
    assert.equal(readFileSync(join(f.logs, "hook-ran"), "utf8"), "ran\n");
    assert.equal(git(root, "show", "HEAD:CHANGE.md"), "change");
    assert.equal(git(root, "status", "--porcelain"), "");
  });
}

for (const scenario of ["existing lock", "hook lock", "unchecked edit"]) {
  test(`commit respects ${scenario} when a hook clears Git variables`, () => {
    const f = fixture();
    assertSucceeded(prepare(f));
    const root = worktreeOf(f);
    const index = git(
      root,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    );
    const before = readFileSync(index);
    const head = git(root, "rev-parse", "HEAD");
    const hook = git(
      root,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "hooks/pre-commit",
    );
    if (scenario === "existing lock") writeFileSync(index + ".lock", "other");
    writeFileSync(
      hook,
      `#!/bin/sh
set -e
unset $(git rev-parse --local-env-vars)
${scenario === "hook lock" ? 'printf other > "$(git rev-parse --git-path index).lock"; exit 1' : "printf unchecked > CHANGE.md"}
git add CHANGE.md
`,
      { mode: 0o755 },
    );
    fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
    assertStopped(
      implementAndFinalize(f),
      scenario === "unchecked edit" ? "tree-changed" : "commit-failed",
    );
    assert.equal(git(root, "rev-parse", "HEAD"), head);
    if (scenario !== "unchecked edit") {
      assert.equal(readFileSync(index + ".lock", "utf8"), "other");
      if (scenario === "existing lock")
        assert.deepEqual(readFileSync(index), before);
    }
    assert.equal((launchRecord(root).reviews as unknown[]).length, 1);
  });
}

for (const partial of [false, true]) {
  test(`commitAll rechecks a same-second same-size edit after copying the index, partial = ${partial}`, () => {
    const f = fixture();
    commitToBase(f, { "tracked.txt": "old" });
    assertSucceeded(prepare(f));
    const root = worktreeOf(f);
    const file = join(root, "tracked.txt");
    const index = git(
      root,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    );
    const head = git(root, "rev-parse", "HEAD");
    const second = Math.floor(Date.now() / 1000) - 2;
    git(root, "config", "--local", "user.name", "launch-test");
    git(root, "config", "--local", "user.email", "launch-test@example.invalid");
    git(root, "config", "--local", "core.trustctime", "false");
    writeFileSync(file, partial ? "mid" : "old");
    utimesSync(file, second, second);
    git(root, "add", "tracked.txt");
    utimesSync(index, second, second);
    writeFileSync(file, "new");
    utimesSync(file, second, second);
    assert.equal(statSync(file).mtimeMs, statSync(index).mtimeMs);
    assert.equal(git(root, "show", ":tracked.txt"), partial ? "mid" : "old");
    const tree = treeHash(root);
    assert.ok(tree);
    assert.equal(
      commitAll(root, head, "same-second edit", tree, headOf(root)!),
      null,
    );
    assert.equal(git(root, "show", "HEAD:tracked.txt"), "new");
    assert.equal(git(root, "rev-parse", "HEAD^{tree}"), tree);
    assert.equal(git(root, "status", "--porcelain"), "");
  });
}

test("commit refuses a stale HEAD even when the external commit has the same tree", () => {
  const f = fixture();
  assertSucceeded(prepare(f));
  const root = worktreeOf(f);
  const head = git(root, "rev-parse", "HEAD");
  git(root, "config", "--local", "user.name", "launch-test");
  git(root, "config", "--local", "user.email", "launch-test@example.invalid");
  const expected = headOf(root)!;
  writeFileSync(join(root, "change.txt"), "checked");
  const tree = treeHash(root);
  assert.ok(tree);
  const external = git(
    root,
    "commit-tree",
    "HEAD^{tree}",
    "-p",
    head,
    "-m",
    "external",
  );
  git(root, "update-ref", "HEAD", external, head);
  const problem = commitAll(root, head, "checked", tree, expected);
  assert.equal(git(root, "rev-parse", "HEAD"), external);
  assert.equal(problem?.reason, "commit-failed");
  assert.match(problem?.detail ?? "", /HEAD changed/);
});
