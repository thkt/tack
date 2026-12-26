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
} from "./_launch-fixture.ts";

import { stageTimingOf } from "../scripts/stage-timing.ts";
import { treeHash } from "../../_lib/gate_record.ts";
import { commitAll, preparedAt } from "../scripts/launch-state.ts";
import { nextOf } from "../scripts/rounds.ts";

useLaunchFixture();

for (const when of ["unchanged", "during-check", "before-commit"]) {
  test(
    `259 settlement binds success to the checked tree: ${when}`,
    { timeout: 120_000 },
    () => {
      const f = fixture();
      commitToBase(f, {
        "package.json": JSON.stringify({
          scripts: { "check:feedback": "echo checked" },
        }),
        "package-lock.json": "{}\n",
        "259-safe.txt": "safe0000",
      });
      const editor = join(f.logs, "259-editor.ts");
      writeFileSync(
        editor,
        `import {statSync,writeFileSync,utimesSync} from 'node:fs';
const path='259-safe.txt';const stat=statSync(path);writeFileSync(path,'safe1111');utimesSync(path,stat.atime,stat.mtime);`,
      );
      const checker = join(f.logs, "259-checker.ts");
      writeFileSync(
        checker,
        `import {spawnSync} from 'node:child_process';import {writeFileSync} from 'node:fs';
if (${JSON.stringify(when)}==='during-check') {const ran=spawnSync(process.execPath,[${JSON.stringify(editor)}],{stdio:'inherit'});if(ran.status!==0)process.exit(1);}
writeFileSync(${JSON.stringify(join(f.logs, "259-check-finished"))},'finished');`,
      );
      const quote = (value: string) =>
        "'" + value.replaceAll("'", "'\\''") + "'";
      writeFileSync(
        join(f.bin, "npm"),
        `#!/bin/sh\n[ "$1" = ci ] && exit 0\nexec ${quote(process.execPath)} ${quote(checker)}\n`,
        { mode: 0o755 },
      );
      assert.equal(prepare(f).status, 0);
      const root = worktreeOf(f);
      utimesSync(join(root, "259-safe.txt"), 1_700_000_000, 1_700_000_000);
      const head = git(root, "rev-parse", "HEAD");
      const staged = git(root, "write-tree");
      const mtime = statSync(join(root, "259-safe.txt")).mtimeMs;
      fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
      if (when === "before-commit")
        interceptGit(
          f,
          `if [ "$1" = status ] && [ -f "$LOGS/259-check-finished" ] && [ ! -f "$LOGS/259-edited" ]; then
  touch "$LOGS/259-edited"
  ${quote(process.execPath)} ${quote(editor)}
fi`,
        );
      const result = implementAt(f);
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
      assert.equal(
        result.status,
        1,
        JSON.stringify({
          result: JSON.parse(result.stdout),
          checks: stored.checks,
        }),
      );
      assertStopped(result, "tree-changed");
      assert.equal(git(root, "rev-parse", "HEAD"), head);
      assert.equal(git(root, "write-tree"), staged);
      assert.equal(
        readFileSync(join(root, "259-safe.txt"), "utf8"),
        "safe1111",
      );
      assert.equal(statSync(join(root, "259-safe.txt")).mtimeMs, mtime);
      assert.ok(!stored.reviews);
      const next = nextOf(root, preparedAt(root), true, false);
      assert.equal(next.kind, "call");
      assert.equal("action" in next && next.action, "continue");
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

for (const stop of [
  "late edit",
  "hook rejection",
  "hook clearing Git variables",
  "hook staging unchecked content",
  "hook staging unchecked content only in the index",
])
  test(
    `partial index survives ${stop} after staging`,
    { timeout: 120_000 },
    () => {
      const f = fixture();
      commitToBase(f, { "partial.txt": "base" });
      assert.equal(prepare(f).status, 0);
      const root = worktreeOf(f);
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
      if (stop !== "late edit") {
        const hook = git(
          root,
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          "hooks/pre-commit",
        );
        const command =
          stop === "hook rejection"
            ? "exit 1"
            : stop === "hook staging unchecked content"
              ? "printf unchecked > CHANGE.md\ngit add CHANGE.md"
              : stop === "hook staging unchecked content only in the index"
                ? 'git update-index --cacheinfo 100644,"$(printf unchecked | git hash-object -w --stdin)",CHANGE.md'
                : "unset $(git rev-parse --local-env-vars)\ngit add partial.txt";
        writeFileSync(hook, `#!/bin/sh\n${command}\n`, { mode: 0o755 });
      } else
        interceptGit(
          f,
          `if [ "$1" = write-tree ] && [ "$GIT_INDEX_FILE" = "${index}.lock" ]; then
  printf late > partial.txt
fi`,
        );
      const unchecked = stop.startsWith("hook staging unchecked content");
      assertStopped(
        implementAt(f),
        stop === "late edit" || unchecked ? "tree-changed" : "commit-failed",
      );
      assert.equal(git(root, "rev-parse", "HEAD"), head);
      assert.deepEqual(readFileSync(index), before);
      assert.equal(git(root, "show", ":partial.txt"), "part");
      assert.equal(
        readFileSync(file, "utf8"),
        stop === "late edit" ? "late" : "work",
      );
      assert.ok(!launchRecord(root).reviews);
    },
  );

test(
  "a missing skip-worktree path cannot become a committed deletion",
  { timeout: 120_000 },
  () => {
    const f = fixture();
    commitToBase(f, { "large.txt": "tracked" });
    assert.equal(prepare(f).status, 0);
    const root = worktreeOf(f);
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
    assertStopped(implementAt(f), "tree-changed");
    assert.equal(git(root, "rev-parse", "HEAD"), head);
    assert.deepEqual(readFileSync(index), before);
    assert.equal(git(root, "show", ":large.txt"), "tracked");
    assert.ok(!launchRecord(root).reviews);
  },
);

for (const mode of ["kept", "cleared", "cleared on staged retry"]) {
  test(`pre-commit can stage checked content with Git environment ${mode}`, () => {
    const f = fixture();
    assert.equal(prepare(f).status, 0);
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
      assertStopped(implementAt(f), "commit-failed");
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
      const resumed = run(f, ["resume", root]);
      assert.notEqual(
        JSON.parse(resumed.stdout).reason,
        "commit-failed",
        resumed.stdout,
      );
    } else assertSucceeded(implementAt(f));
    assert.equal(readFileSync(join(f.logs, "hook-ran"), "utf8"), "ran\n");
    assert.equal(git(root, "show", "HEAD:CHANGE.md"), "change");
    assert.equal(git(root, "status", "--porcelain"), "");
  });
}

for (const scenario of ["existing lock", "hook lock", "unchecked edit"]) {
  test(`commit respects ${scenario} when a hook clears Git variables`, () => {
    const f = fixture();
    assert.equal(prepare(f).status, 0);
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
      implementAt(f),
      scenario === "unchecked edit" ? "tree-changed" : "commit-failed",
    );
    assert.equal(git(root, "rev-parse", "HEAD"), head);
    if (scenario !== "unchecked edit") {
      assert.equal(readFileSync(index + ".lock", "utf8"), "other");
      if (scenario === "existing lock")
        assert.deepEqual(readFileSync(index), before);
    }
    assert.ok(!launchRecord(root).reviews);
  });
}

for (const partial of [false, true]) {
  test(`commitAll rechecks a same-second same-size edit after copying the index, partial = ${partial}`, () => {
    const f = fixture();
    commitToBase(f, { "tracked.txt": "old" });
    assert.equal(prepare(f).status, 0);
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
    assert.equal(commitAll(root, head, "same-second edit", tree), null);
    assert.equal(git(root, "show", "HEAD:tracked.txt"), "new");
    assert.equal(git(root, "rev-parse", "HEAD^{tree}"), tree);
    assert.equal(git(root, "status", "--porcelain"), "");
  });
}
