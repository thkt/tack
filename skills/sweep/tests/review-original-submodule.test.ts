/// <reference types="node" />
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setupLinked } from "./push-fixture.ts";

function setup(t: TestContext) {
  const f = setupLinked(t, { chosen: "before" });
  const git = (...args: string[]) => f.git("-C", f.source, ...args);
  git("-c", "protocol.file.allow=always", "submodule", "add", join(f.dir, "origin.git"), "nested");
  git("commit", "-m", "add submodule");
  git("push", "origin", "HEAD:refs/heads/main");
  git("config", "submodule.nested.ignore", "all");
  f.git("merge", "--ff-only", git("rev-parse", "HEAD"));
  f.git("-c", "protocol.file.allow=always", "submodule", "update", "--init");
  return { ...f, original: git };
}

test("initial inspection excludes a dirty submodule configured to ignore changes", (t) => {
  const f = setup(t);
  const git = f.original;
  writeFileSync(join(f.source, "nested", "chosen"), "private");
  assert.equal(git("--no-optional-locks", "status", "--porcelain", "-uall"), "");
  assert.match(git("--no-optional-locks", "status", "--porcelain", "-uall", "--ignore-submodules=none"), / M nested/);
  const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  const inspection = doc.match(/^1\. `git ([^`]+)`/m);
  assert.ok(inspection);
  const index = join(f.source, ".git/index");
  const before = readFileSync(index);
  assert.match(git(...inspection[1].split(" ")), / M nested/);
  assert.match(git("sweep-status"), / M nested/);
  assert.deepEqual(readFileSync(index), before);

  writeFileSync(join(f.cwd, "nested", "chosen"), "unintended");
  assert.equal(f.git("--no-optional-locks", "status", "--porcelain", "-uall"), "");
  const preparation = doc.match(/依存関係を用意する。.*?`git ([^`]*status[^`]*)`/);
  assert.ok(preparation);
  assert.match(f.git(...preparation[1].split(" ")), / M nested/);
});

test("tree and publish reject a dirty submodule configured to ignore changes", (t) => {
  const f = setup(t);
  const base = f.git("rev-parse", "HEAD");
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const target = digest(JSON.stringify({ repository: "team/project", id: "R1", defaultBranch: "main", base, worktree: f.cwd, branch: f.branch }));
  writeFileSync(join(f.cwd, "chosen"), "reviewed");
  const checked = f.run("tree", target, base, "chosen");
  assert.equal(checked.status, 0, checked.stdout);
  writeFileSync(join(f.cwd, "nested", "chosen"), "unintended");
  assert.equal(f.git("--no-optional-locks", "status", "--porcelain", "-uall"), " M chosen");
  const body = "Changed chosen. Tests passed.";
  const path = join(f.dir, "body");
  writeFileSync(path, body);
  const results = [
    f.run("tree", target, base, "chosen"),
    f.run("publish", target, base, JSON.parse(checked.stdout).tree, "[Chore] dead 1", path, digest(body), "chosen"),
  ];
  assert.deepEqual(results.map((result) => JSON.parse(result.stdout).stage), ["tree", "preflight"]);
  for (const result of results) {
    assert.equal(result.status, 1, result.stdout);
    assert.match(JSON.parse(result.stdout).detail, /Unlisted change: .*nested/);
  }
  assert.equal(f.git("diff", "--cached", "--name-only"), "");
  assert.equal(f.git("rev-parse", "HEAD"), base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
});
