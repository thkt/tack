/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("the original inspection excludes staged edits hidden by a replacement commit", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const git = (...args: string[]) => f.git("-C", f.source, ...args);
  writeFileSync(join(f.source, "chosen"), "private");
  git("add", "chosen");
  const replacement = git("commit-tree", git("write-tree"), "-m", "replacement");
  git("replace", f.base, replacement);
  assert.equal(git("--no-optional-locks", "status", "--porcelain", "-uall"), "");
  assert.equal(git("--no-replace-objects", "--no-optional-locks", "status", "--porcelain", "-uall"), "M  chosen");
  assert.equal(git("ls-files", "-v", "chosen"), "H chosen");
  const index = join(f.source, ".git/index");
  const before = readFileSync(index);
  assert.equal(f.inspect(f.source).find((row) => row.path === "chosen")?.index, "M ");
  assert.deepEqual(readFileSync(index), before);
});
