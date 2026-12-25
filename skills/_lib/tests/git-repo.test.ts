/// <reference types="node" />
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gateLocation, git, treeHash } from "../gate_record.ts";
import { withTempRepo } from "./_git-repo.ts";

test("helper repositories disable automatic GC and maintenance", () => {
  withTempRepo((repo) => {
    assert.equal(git(["config", "gc.auto"], repo), "0");
    assert.equal(git(["config", "maintenance.auto"], repo), "false");
    writeFileSync(join(repo, "first"), "staged");
    assert.equal(git(["add", "first"], repo), "");
    assert.equal(git(["config", "gc.auto", "1"], repo), "");
    withTempRepo((other) => {
      assert.notEqual(repo, other);
      assert.equal(git(["config", "gc.auto"], other), "0");
      assert.equal(git(["ls-files"], other), "");
      assert.equal(existsSync(join(other, "first")), false);
    });
    assert.equal(git(["ls-files"], repo), "first");
  });
});

test("the helper removes the repository even when the body throws", () => {
  let capturedRepo = "";
  assert.throws(
    () =>
      withTempRepo((repo) => {
        capturedRepo = repo;
        throw new Error("body boom");
      }),
    /body boom/,
  );
  assert.notEqual(capturedRepo, "");
  assert.equal(existsSync(capturedRepo), false);
});

test("a repository without the helper inherits gc.auto", () => {
  const repo = mkdtempSync(join(tmpdir(), "git-repo-control-"));
  try {
    assert.equal(git(["init", "-q"], repo), "");
    assert.notEqual(git(["config", "gc.auto"], repo), "0");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("gate paths from a subdirectory preserve spaces and embedded newlines", () => {
  withTempRepo((repo) => {
    for (const name of ["two words", "two\nlines"]) {
      const root = join(repo, name);
      const nested = join(root, "nested");
      mkdirSync(nested, { recursive: true });
      assert.equal(git(["init", "-q"], root), "");
      assert.deepEqual(gateLocation(nested), {
        root: realpathSync(root),
        dir: join(realpathSync(root), ".git", "agent-gate"),
      });
    }
  });
});

test("a tracked ignored symlink belongs to the working tree even with a missing target", () => {
  withTempRepo((repo) => {
    writeFileSync(join(repo, ".gitignore"), "link\n");
    symlinkSync("missing", join(repo, "link"));
    assert.equal(git(["add", "-f", ".gitignore", "link"], repo), "");
    const staged = git(["write-tree"], repo);
    assert.ok(staged);
    assert.equal(treeHash(repo), staged);
    rmSync(join(repo, "link"));
    const deleted = treeHash(repo);
    assert.ok(deleted);
    assert.notEqual(deleted, staged);
    assert.equal(git(["write-tree"], repo), staged);
  });
});
