import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { treeHash } from "../gate_record.ts";
import { GIT_ENV, withTempRepo } from "./_git-repo.ts";

const git = (root: string, args: string[], input?: string, index?: string) =>
  execFileSync("git", args, {
    cwd: root,
    env: { ...GIT_ENV, ...(index ? { GIT_INDEX_FILE: index } : {}) },
    input,
    encoding: "utf8",
  }).replace(/\n$/, "");

function legacy(root: string) {
  const scratch = mkdtempSync(join(tmpdir(), "tree-hash-legacy-oracle-"));
  try {
    const ignored = git(root, ["ls-files", "-z", "-ci", "--exclude-standard"]);
    const index = join(scratch, "index");
    git(root, ["add", "-A"], undefined, index);
    if (ignored)
      git(
        root,
        ["update-index", "--add", "--remove", "-z", "--stdin"],
        ignored,
        index,
      );
    return git(root, ["write-tree"], undefined, index);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function state(root: string): unknown {
  const index = git(root, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ]);
  const walk = (dir: string): unknown[] =>
    readdirSync(dir)
      .sort()
      .filter((n) => n !== ".git")
      .map((name) => {
        const path = join(dir, name),
          stat = lstatSync(path);
        return [
          name,
          stat.mode,
          stat.isSymbolicLink()
            ? readlinkSync(path)
            : stat.isDirectory()
              ? walk(path)
              : readFileSync(path).toString("hex"),
        ];
      });
  return [readFileSync(index).toString("hex"), walk(root)];
}

test("legacy comparison at every mixed, ignored, partial, deleted, mode and symlink state preserves each call", () => {
  withTempRepo((root) => {
    git(root, ["config", "core.filemode", "true"]);
    for (let i = 0; i < 100; i++)
      writeFileSync(join(root, `file-${i}`), `base-${i}\n`);
    symlinkSync("file-0", join(root, "link"));
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "fixture"]);
    const verify = (stage: string) => {
      const before = state(root),
        expected = legacy(root);
      assert.deepEqual(state(root), before, stage + " oracle preservation");
      for (let i = 0; i < 3; i++) {
        assert.equal(treeHash(root), expected, stage);
        assert.deepEqual(state(root), before, `${stage} call ${i}`);
      }
      console.log(JSON.stringify({ stage, legacyTree: expected }));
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

test("legacy submodule comparison preserves both indexes and dirty child content after each call", () => {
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
    for (let stage = 0; stage < 2; stage++) {
      if (stage) {
        writeFileSync(join(child, "value"), "second\n");
        git(child, ["add", "."]);
        git(child, ["commit", "-qm", "second"]);
        writeFileSync(join(child, "value"), "partially staged\n");
        git(child, ["add", "value"]);
        writeFileSync(join(child, "value"), "unstaged child\n");
      }
      const before = [state(root), state(child)],
        expected = legacy(root);
      for (let i = 0; i < 3; i++) {
        assert.equal(treeHash(root), expected);
        assert.deepEqual(
          [state(root), state(child)],
          before,
          `submodule ${stage} call ${i}`,
        );
      }
      console.log(
        JSON.stringify({ stage: `submodule ${stage}`, legacyTree: expected }),
      );
    }
  });
});
