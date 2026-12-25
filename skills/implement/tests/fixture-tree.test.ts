import assert from "node:assert/strict";
import {
  chmodSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  treeHash,
  gateLocation,
  git as readGit,
} from "../../_lib/gate_record.ts";
import { fixtureTree, fixtureGate, fixtureGit } from "./_fixture-tree.ts";
import {
  prepared,
  worktreeOf,
  useLaunchFixture,
  git,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("a fixture tree follows bytes, modes, ignored index entries and restored paths", () => {
  const root = worktreeOf(prepared());
  const read = fixtureTree(treeHash);
  const check = () => {
    const expected: string[] = [];
    const tree = treeHash(root, expected);
    assert.ok(tree);
    for (let i = 0; i < 2; i++) {
      const paths: string[] = [];
      assert.equal(read(root, paths), tree);
      assert.deepEqual(paths, expected);
      paths.length = 0;
    }
  };
  check();
  const path = join(root, "base.txt");
  const before = statSync(path);
  const original = readFileSync(path);
  writeFileSync(path, Buffer.alloc(original.length, 97));
  utimesSync(path, before.atime, before.mtime);
  check();
  chmodSync(path, 0o755);
  check();
  unlinkSync(path);
  check();
  writeFileSync(path, original);
  writeFileSync(join(root, ".gitignore"), "base.txt\n");
  check();
  git(root, "rm", "--cached", "base.txt");
  check();
});

test("a fixture lookup follows a changed worktree pointer", () => {
  const root = worktreeOf(prepared());
  const lookup = fixtureGate(gateLocation);
  const path = join(root, ".git");
  const link = readFileSync(path);
  const expected = gateLocation(root);
  assert.ok(expected);
  assert.deepEqual(lookup(root), expected);
  assert.deepEqual(lookup(root), expected);
  writeFileSync(path, "gitdir: " + join(root, "absent") + "\n");
  assert.equal(lookup(root), null);
  writeFileSync(path, link);
  assert.deepEqual(lookup(root), expected);
});

test("fixture HEAD follows detached checkouts, branch movement and an unreadable ref", () => {
  const root = prepared().repo;
  const read = fixtureGit(readGit);
  const check = () =>
    assert.equal(
      read(["rev-parse", "HEAD"], root),
      git(root, "rev-parse", "HEAD"),
    );
  check();
  git(root, "checkout", "--detach", "HEAD");
  check();
  git(root, "checkout", "--detach", "HEAD^");
  check();
  git(root, "checkout", "main");
  check();
  git(root, "commit", "--allow-empty", "-m", "next");
  check();
  writeFileSync(join(root, ".git/HEAD"), "invalid");
  assert.equal(read(["rev-parse", "HEAD"], root), null);
});

test("fixture HEAD checks the actual commit after a detached checkout", () => {
  const root = prepared().repo;
  const read = fixtureGit(readGit);
  const base = git(root, "rev-parse", "HEAD");
  const previous = git(root, "rev-parse", "HEAD^");
  assert.notEqual(base, previous);
  assert.equal(read(["checkout", "--quiet", "--detach", base], root), "");
  git(root, "checkout", "--quiet", "--detach", previous);
  assert.equal(read(["rev-parse", "HEAD"], root), previous);
});
