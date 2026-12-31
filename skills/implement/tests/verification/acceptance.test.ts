import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";

import { acceptanceCopy } from "../../scripts/verification/independent.ts";
import {
  assertSucceeded,
  checkedPackage,
  interceptGit,
  launchPathOf,
  IMPLEMENTED,
  prepareVerification,
  commitToBase,
  fakeRounds,
  fakeGh,
  fixture,
  git,
  ISSUE_REPLY,
  implementAt,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/launcher.ts";
import { logLines } from "../fixtures/command.ts";

useLaunchFixture();

test("verification isolates each checkout and its Git metadata", () => {
  const f = fixture();
  symlinkSync("base.txt", join(f.repo, "link"));
  git(f.repo, "add", "link");
  git(f.repo, "commit", "-qm", "relative link");
  const base = git(f.repo, "rev-parse", "HEAD");
  const source = join(f.root, "source-link");
  symlinkSync(f.repo, source);
  const checkout = () => acceptanceCopy({ root: source, dir: f.root }, base);
  const firstCopy = checkout();
  assert.ok("dir" in firstCopy);
  const { dir: first } = firstCopy;

  writeFileSync(join(first, "extra"), "private");
  writeFileSync(join(first, "base.txt"), "modified");
  writeFileSync(join(first, ".git", "index"), "damaged");
  git(first, "remote", "add", "private", f.repo);
  const secondCopy = checkout();
  assert.ok("dir" in secondCopy);
  const { dir: second } = secondCopy;
  assert.notEqual(first, second);
  assert.equal(
    git(second, "rev-parse", "HEAD", "HEAD^{tree}"),
    `${base}\n${secondCopy.tree}`,
  );
  assert.equal(git(second, "status", "--porcelain"), "");
  assert.equal(git(second, "remote"), "");
  assert.equal(readlinkSync(join(second, "link")), "base.txt");
  assert.equal(readFileSync(join(second, "link"), "utf8"), "base\n");
  assert.ok(!existsSync(join(second, "extra")));
});

test("implementation fetches one base for verification and integration but installs in each private checkout", () => {
  const f = fixture();
  const files = checkedPackage("exit 0");
  const manifest = JSON.parse(files["package.json"]);
  delete manifest.scripts;
  commitToBase(f, {
    ...files,
    "package.json": JSON.stringify(manifest),
    "control/index.js": "module.exports=42;",
  });
  fakeGh(f, ISSUE_REPLY);
  prepareVerification(f);
  fakeRounds(f, {
    implement: [IMPLEMENTED],
  });
  interceptGit(
    f,
    `if [ "$1" = fetch ] && [ -d .git ]; then echo "$PWD" >> "$LOGS/seeds"; fi
 if [ "$1" = checkout ]; then echo "$PWD" >> "$LOGS/checkouts"; fi`,
  );
  writeFileSync(
    join(f.bin, "bun"),
    `#!/bin/sh
 if [ "$1" = install ] && [ -d .git ]; then
    echo "$PWD $*" >> "$LOGS/installs"
    '${process.execPath}' "$@" || exit $?
    ln node_modules/control/index.js "$LOGS/\${PWD##*/}-dep"
    exit $?
 fi
 exec '${process.execPath}' "$@"
 `,
    { mode: 0o755 },
  );
  assertSucceeded(implementAt(f));
  const gate = dirname(launchPathOf(f));
  const copies = readdirSync(gate, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => join(gate, name))
    .filter((dir) =>
      statSync(join(dir, ".git"), { throwIfNoEntry: false })?.isDirectory(),
    );
  const seeds = logLines(f, "seeds").filter((dir) => dir !== f.repo);
  assert.equal(seeds.length, 1);
  assert.deepEqual(logLines(f, "checkouts"), seeds);
  assert.deepEqual(seeds, copies);
  const installs = logLines(f, "installs");
  assert.equal(copies.length, 1);
  assert.equal(installs.length, copies.length);
  const inodes = new Set<number>();
  for (const dir of copies) {
    const install = installs.find((line) => line.startsWith(dir + " "));
    assert.ok(
      install?.includes("--prefer-offline") &&
        install.includes("--frozen-lockfile") &&
        install.includes("--ignore-scripts"),
    );
    const dep = join(f.logs, basename(dir) + "-dep");
    assert.equal(readFileSync(dep, "utf8"), "module.exports=42;");
    inodes.add(statSync(dep).ino);
    assert.ok(!existsSync(join(dir, "node_modules")));
    assert.equal(
      readFileSync(join(dir, "control", "index.js"), "utf8"),
      "module.exports=42;",
    );
  }
  assert.equal(inodes.size, copies.length);
  assert.ok(
    existsSync(join(worktreeOf(f), "node_modules", "control", "index.js")),
  );
});
