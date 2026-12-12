/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("preparation inspection detects a hidden edit in an initialized submodule", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const source = (...args: string[]) => f.git("-C", f.source, ...args);
  source("-c", "protocol.file.allow=always", "submodule", "add", join(f.dir, "origin.git"), "nested");
  source("commit", "-m", "add submodule");
  f.git("merge", "--ff-only", source("rev-parse", "HEAD"));
  f.git("-c", "protocol.file.allow=always", "submodule", "update", "--init");
  assert.equal(f.git("sweep-status"), "");
  f.git("-C", "nested", "update-index", "--assume-unchanged", "chosen");
  writeFileSync(join(f.cwd, "nested", "chosen"), "unreviewed");
  assert.equal(f.git("-C", "nested", "show", "HEAD:chosen"), "before");
  assert.equal(f.git("--no-optional-locks", "status", "--porcelain", "-uall", "--ignore-submodules=none"), "");
  assert.equal(f.git("ls-files", "-v", "nested"), "H nested");
  const indexes = () => [".", "nested"].map(path => readFileSync(join(f.git("-C", path, "rev-parse", "--absolute-git-dir"), "index")));
  const before = indexes();
  assert.match(f.git("sweep-status"), /nested/);
  assert.deepEqual(indexes(), before);
  source("-C", "nested", "update-index", "--assume-unchanged", "chosen");
  writeFileSync(join(f.source, "nested", "chosen"), "private");
  assert.match(source("sweep-status"), /nested/);
});

test("inspection reaches initialized submodules below the first level", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const bare = join(f.dir, "origin.git");
  const git = (...args: string[]) => f.git("-c", "protocol.file.allow=always", ...args);
  git("submodule", "add", bare, "inner");
  git("commit", "-m", "add inner");
  git("push", "origin", "HEAD:refs/heads/main");
  git("submodule", "add", bare, "outer");
  git("commit", "-m", "add outer");
  git("submodule", "update", "--init", "--recursive");
  assert.equal(f.git("sweep-status"), "");
  f.git("-C", "outer/inner", "update-index", "--assume-unchanged", "chosen");
  writeFileSync(join(f.cwd, "outer/inner/chosen"), "unreviewed");
  assert.match(f.git("sweep-status"), /outer\/inner/);
  mkdirSync(join(f.cwd, "subdir"));
  assert.match(f.git("-C", "subdir", "sweep-status"), /^ M outer\/inner$/m);
});
