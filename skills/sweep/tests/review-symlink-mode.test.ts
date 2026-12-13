/// <reference types="node" />
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setupLinked } from "./push-fixture.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

function setup(t: TestContext) {
  const f = setupLinked(t, { chosen: "before", target: "content" });
  const link = join(f.cwd, "link");
  symlinkSync("target", link);
  f.git("add", "link");
  f.git("commit", "-m", "base with link");
  const base = f.git("rev-parse", "HEAD");
  f.git("push", "origin", "HEAD:refs/heads/main");
  const target = digest(JSON.stringify({ repository: "team/project", id: "R1", defaultBranch: "main", base, worktree: f.cwd, branch: f.branch }));
  f.git("config", "core.symlinks", "false");
  writeFileSync(join(f.cwd, "chosen"), "after");
  const replace = () => {
    rmSync(link);
    writeFileSync(link, "target");
  };
  const tree = (...paths: string[]) => f.run("tree", target, base, ...paths);
  const body = "Changed chosen. Tests passed.";
  const path = join(f.dir, "body");
  writeFileSync(path, body);
  const publish = (id: string, ...paths: string[]) => f.run("publish", target, base, id, "[Chore] dead 1", path, digest(body), ...paths);
  return { ...f, base, replace, tree, publish };
}

test("the post-preparation inspection detects executable and symlink changes", (t) => {
  const f = setup(t);
  writeFileSync(join(f.cwd, "chosen"), "before");
  f.git("config", "core.fileMode", "false");
  chmodSync(join(f.cwd, "chosen"), 0o755);
  f.replace();
  assert.equal(f.git("--no-optional-locks", "status", "--porcelain", "-uall"), "");
  const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  const inspection = doc.match(/依存関係を用意する。.*?`git ([^`]*status[^`]*)`/);
  assert.ok(inspection);
  assert.equal(f.git(...inspection[1].split(" ")), " M chosen\n T link");
});

test("tree and publish reject an unlisted symlink replaced with a regular file", (t) => {
  const f = setup(t);
  const checked = f.tree("chosen");
  assert.equal(checked.status, 0, checked.stdout);
  f.replace();
  assert.match(f.git("--no-optional-locks", "-c", "core.symlinks=true", "status", "--porcelain"), / T link/);
  const results = [f.tree("chosen"), f.publish(JSON.parse(checked.stdout).tree, "chosen")];
  for (const result of results) {
    assert.equal(result.status, 1, result.stdout);
    assert.match(JSON.parse(result.stdout).detail, /link/);
  }
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
});

test("a reviewed symlink replacement reaches the remote as a regular file", (t) => {
  const f = setup(t);
  f.replace();
  const checked = f.tree("chosen", "link");
  assert.equal(checked.status, 0, checked.stdout);
  const tree = JSON.parse(checked.stdout).tree;
  assert.match(f.git("ls-tree", tree, "link"), /^100644 /);
  const result = f.publish(tree, "chosen", "link");
  assert.equal(JSON.parse(result.stdout).stage, "pr", result.stdout);
  assert.match(f.remote("ls-tree", f.branch, "link"), /^100644 /);
  assert.equal(f.git("config", "core.symlinks"), "false");
});

test("initial inspection detects a type change even with core.symlinks disabled", (t) => {
  const f = setup(t);
  const git = (...args: string[]) => f.git("-C", f.source, ...args);
  git("-c", "core.symlinks=true", "switch", "--detach", f.base);
  const link = join(f.source, "link");
  rmSync(link);
  writeFileSync(link, "target");
  const index = join(f.source, ".git/index");
  const before = readFileSync(index);
  const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  const inspection = doc.match(/^1\. `git ([^`]+)`/m);
  assert.ok(inspection);
  assert.match(git(...inspection[1].split(" ")), / T link/);
  assert.deepEqual(readFileSync(index), before);
});
