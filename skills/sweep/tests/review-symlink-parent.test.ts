/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupLinked } from "./push-fixture.ts";

test("tree rejects an outside file reached through a symlink followed by a parent component", (t) => {
  const { cwd, dir, tree } = setupLinked(t, { file: "original" });
  const outside = join(dir, "outside");
  mkdirSync(join(outside, "child"), { recursive: true });
  writeFileSync(join(cwd, "file"), "unrelated local work");
  writeFileSync(join(outside, "file"), "outside");
  symlinkSync(join(outside, "child"), join(cwd, "link"), "dir");
  assert.equal(realpathSync.native(cwd + "/link/../file"), realpathSync.native(join(outside, "file")));
  const result = tree("link/../file", "link");
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).ok, false);
});

test("tree keeps a final symlink entry and handles a deletion under a removed directory", (t) => {
  const { cwd, dir, git, tree } = setupLinked(t, { "gone/file": "original" });
  const outside = join(dir, "outside");
  mkdirSync(outside);
  rmSync(join(cwd, "gone"), { recursive: true });
  symlinkSync(outside, join(cwd, "link"), "dir");
  const result = tree("gone/file", "link");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const id = JSON.parse(result.stdout).tree;
  assert.equal(git("ls-tree", "-r", "--name-only", id), "link");
  assert.match(git("ls-tree", id, "link"), /^120000 /);
  assert.equal(git("show", id + ":link"), outside);
});
