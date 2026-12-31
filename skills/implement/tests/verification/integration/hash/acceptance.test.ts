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
  fakeContinuer,
  fixture,
  git,
  headOf,
  implementAndFinalize,
  acceptAndFinalize,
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
  test(`a check-time edit is checked on resume before a success can authorize the edited tree: first exit ${firstExit}`, () => {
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
      `import {appendFileSync,existsSync,readFileSync,statSync,utimesSync,writeFileSync} from "node:fs";
appendFileSync(process.env.LOGS+"/check-inputs",JSON.stringify(readFileSync("watched.txt","utf8"))+"\\n");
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
    const first = outputOf(implementAndFinalize(f));
    const root = worktreeOf(f),
      current = treeHash(root);
    assert.equal(readFileSync(join(root, "watched.txt"), "utf8"), "safe1111\n");
    const inputs = () =>
      readFileSync(join(f.logs, "check-inputs"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    assert.equal(inputs()[0], "safe0000\n");
    const checks = () =>
      launchRecord(root).checks as { tree: string; outcome: string }[];
    function assertChecked() {
      assert.equal(inputs().at(-1), "safe1111\n");
      assert.equal(checks().at(-1)?.tree, treeHash(root));
    }
    function assertUncommitted() {
      assert.equal(headOf(f), originalHead);
      if (
        checks().some(
          (check) => check.outcome === "passed" && check.tree === current,
        )
      )
        assert.equal(inputs().at(-1), "safe1111\n");
    }
    if (first.ok === true) return assertChecked();
    assertUncommitted();
    fakeContinuer(f, SESSION_REPLY);
    assertSucceeded(continueWork(f));
    const resumed = outputOf(acceptAndFinalize(f));
    if (resumed.ok === true) return assertChecked();
    assertUncommitted();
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
