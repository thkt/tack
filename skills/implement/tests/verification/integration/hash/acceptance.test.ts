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
import { treeHash } from "../../../../../_lib/gate.ts";
import {
  assertSucceeded,
  commitToBase,
  continueWork,
  fakeClaude,
  assertStopped,
  fixture,
  git,
  headOf,
  implementAndFinalize,
  launchRecord,
  outputOf,
  prepare,
  SESSION_CHANGE,
  SESSION_REPLY,
  useLaunchFixture,
  worktreeOf,
} from "../../../fixtures/launcher.ts";
import { committed, publishable } from "../../../fixtures/publish.ts";

useLaunchFixture();

for (const firstExit of [0, 1])
  test(`a check-time edit blocks retry until the checked tree is restored: first exit ${firstExit}`, () => {
    const f = fixture();
    commitToBase(f, {
      "package.json": JSON.stringify({
        name: "target",
        private: true,
        scripts: { "check:feedback": "echo checked" },
      }),
      "package-lock.json": "{}\n",
      "watched.txt": "safe0000\n",
    });
    writeFileSync(
      join(f.logs, "editor.ts"),
      `import {existsSync,readFileSync,statSync,utimesSync,writeFileSync} from "node:fs";
if (readFileSync("watched.txt","utf8")!=="safe0000\\n") process.exit(2);
if (!existsSync(process.env.LOGS+"/edited")) {
const before=statSync("watched.txt"); writeFileSync("watched.txt","safe1111\\n"); utimesSync("watched.txt",before.atime,before.mtime);
writeFileSync(process.env.LOGS+"/edited","yes");
process.exit(${firstExit});
}`,
    );
    writeFileSync(
      join(f.bin, "npm"),
      `#!/bin/sh
[ "$1" = ci ] && exit 0
exec '${process.execPath}' "$LOGS/editor.ts"
`,
      { mode: 0o755 },
    );
    assertSucceeded(prepare(f));
    const originalHead = headOf(f);
    fakeClaude(
      f,
      "touch -t 202601010000 watched.txt\n" + SESSION_CHANGE + SESSION_REPLY,
    );
    assertStopped(implementAndFinalize(f), "tree-changed");
    const root = worktreeOf(f);
    const watched = join(root, "watched.txt");
    assert.equal(readFileSync(watched, "utf8"), "safe1111\n");
    const checks = () =>
      launchRecord(root).checks as {
        tree: string;
        outcome: string;
        changed?: boolean;
      }[];
    const [failed] = checks();
    assert.equal(failed.changed, true);
    assert.notEqual(failed.tree, treeHash(root));
    assertStopped(continueWork(f), "tree-changed");
    assert.deepEqual(checks(), [failed]);
    assert.equal(headOf(f), originalHead);
    assert.equal(readFileSync(watched, "utf8"), "safe1111\n");
    writeFileSync(watched, "safe0000\n");
    assertSucceeded(continueWork(f));
    assert.equal(checks().at(-1)?.outcome, "passed");
    assert.equal(git(root, "rev-parse", "HEAD^{tree}"), failed.tree);
    assert.equal(checks().at(-1)?.tree, failed.tree);
  });

for (const edit of [
  "untracked addition",
  "deletion",
  "equal size restored mtime",
] as const) {
  test(`publication rechecks reviewed content after ${edit}`, () => {
    const f = committed();
    const root = worktreeOf(f),
      path = join(root, "README.md");
    const stamp = new Date("2026-01-01T00:00:00Z");
    if (edit === "equal size restored mtime") utimesSync(path, stamp, stamp);
    const oldTree = treeHash(root),
      originalHead = headOf(f);
    if (edit === "untracked addition")
      writeFileSync(join(root, "later.txt"), "later\n");
    else if (edit === "deletion") rmSync(path);
    else {
      const before = statSync(path),
        content = readFileSync(path);
      content[0] = content[0] === 120 ? 121 : 120;
      writeFileSync(path, content);
      utimesSync(path, before.atime, before.mtime);
      assert.equal(statSync(path).size, before.size);
      assert.equal(statSync(path).mtimeMs, before.mtimeMs);
    }
    const index = git(root, "ls-files", "--stage"),
      current = treeHash(root);
    assert.notEqual(current, oldTree);
    const result = publishable(f);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(outputOf(result).ok, false, result.stdout);
    assert.equal(headOf(f), originalHead);
    assert.equal(git(root, "ls-files", "--stage"), index);
    assert.equal(treeHash(root), current);
  });
}
