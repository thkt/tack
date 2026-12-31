import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { treeHash } from "../gate.ts";
import { GIT_ENV, withTempRepo } from "./fixtures/repository.ts";
import { referenceTree } from "./fixtures/tree.ts";

const git = (root: string, args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    env: GIT_ENV,
    encoding: "utf8",
  }).replace(/\n$/, "");

function stateReader(root: string) {
  const index = join(root, ".git", "index");
  const walk = (dir: string): unknown[] =>
    readdirSync(dir)
      .sort()
      .filter((n) => n !== ".git")
      .map((name) => {
        const path = join(dir, name),
          stat = lstatSync(path);
        if (stat.isDirectory()) return [name, stat.mode, walk(path)];
        return [
          name,
          stat.mode,
          stat.isSymbolicLink() ? readlinkSync(path) : readFileSync(path),
        ];
      });
  return () => [readFileSync(index).toString("hex"), walk(root)];
}

test("working tree and index survive mixed, ignored, partial, deleted, mode and symlink changes", () => {
  withTempRepo((root) => {
    git(root, ["config", "core.filemode", "true"]);
    for (let i = 0; i < 100; i++)
      writeFileSync(join(root, `file-${i}`), `base-${i}\n`);
    symlinkSync("file-0", join(root, "link"));
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "fixture"]);
    const state = stateReader(root);
    const verify = (stage: string) => {
      const before = state(),
        expected = referenceTree(root);
      assert.deepEqual(state(), before, stage + " oracle preservation");
      assert.equal(treeHash(root), expected, stage);
      assert.deepEqual(state(), before, stage);
    };
    writeFileSync(join(root, "untracked"), "new\n");
    verify("mixed unchanged");
    const stamp = new Date("2026-01-01T00:00:00Z");
    utimesSync(join(root, "file-0"), stamp, stamp);
    verify("mtime warmed");
    writeFileSync(join(root, "file-0"), "edit-0\n");
    utimesSync(join(root, "file-0"), stamp, stamp);
    assert.equal(lstatSync(join(root, "file-0")).mtimeMs, stamp.getTime());
    verify("equal size restored mtime");
    writeFileSync(join(root, "file-1"), "staged\n");
    git(root, ["add", "file-1"]);
    writeFileSync(join(root, "file-1"), "unstaged\n");
    writeFileSync(join(root, ".gitignore"), "file-1\nignored\n");
    writeFileSync(join(root, "ignored"), "preserve\n");
    rmSync(join(root, "file-2"));
    chmodSync(join(root, "file-3"), 0o755);
    rmSync(join(root, "link"));
    symlinkSync("missing", join(root, "link"));
    verify("ignored partial deletion executable symlink");
    for (let i = 4; i < 100; i++)
      writeFileSync(join(root, `file-${i}`), `bulk-${i}\n`);
    verify("bulk changed");
    writeFileSync(join(root, "later"), "later\n");
    verify("untracked after warm");
  });
});

test("submodule comparison preserves both indexes and dirty child content across commits", () => {
  withTempRepo((root) => {
    const child = join(root, "module");
    mkdirSync(child);
    git(child, ["init", "-q"]);
    writeFileSync(join(child, "value"), "first\n");
    git(child, ["add", "."]);
    git(child, ["commit", "-qm", "first"]);
    writeFileSync(
      join(root, ".gitmodules"),
      '[submodule "module"]\npath = module\nurl = ./module\n',
    );
    git(root, ["add", "."]);
    const state = stateReader(root);
    const childState = stateReader(child);
    for (let stage = 0; stage < 2; stage++) {
      if (stage) {
        writeFileSync(join(child, "value"), "second\n");
        git(child, ["add", "."]);
        git(child, ["commit", "-qm", "second"]);
        writeFileSync(join(child, "value"), "partially staged\n");
        git(child, ["add", "value"]);
        writeFileSync(join(child, "value"), "unstaged child\n");
      }
      const before = [state(), childState()],
        expected = referenceTree(root);
      assert.equal(treeHash(root), expected);
      assert.deepEqual([state(), childState()], before, `submodule ${stage}`);
    }
  });
});
