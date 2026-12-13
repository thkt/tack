/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { setupLinked } from "./push-fixture.ts";

test("tree and publish reject an unlisted tracked edit hidden in an initialized submodule", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const source = (...args: string[]) => f.git("-C", f.source, ...args);
  source("-c", "protocol.file.allow=always", "submodule", "add", join(f.dir, "origin.git"), "nested");
  source("commit", "-m", "add submodule");
  source("push", "origin", "HEAD:refs/heads/main");
  f.git("merge", "--ff-only", source("rev-parse", "HEAD"));
  const start = f.run("start", "refactor/sweep-state");
  assert.equal(start.status, 0, start.stdout);
  const { worktree, target, base, branch } = JSON.parse(start.stdout);
  f.git("-C", worktree, "-c", "protocol.file.allow=always", "submodule", "update", "--init");
  const nested = join(worktree, "nested");
  const script = fileURLToPath(new URL("../scripts/publish.ts", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], {
    cwd: worktree, encoding: "utf8",
    env: { ...process.env, PATH: f.dir + ":" + process.env.PATH, BARE: join(f.dir, "origin.git"), GH_HOST: "github.com",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_SSH_VARIANT: "ssh", GIT_SSH_COMMAND: "fake-ssh" },
  });
  writeFileSync(join(worktree, "chosen"), "reviewed");
  const checked = run("tree", target, base, "chosen");
  assert.equal(checked.status, 0, checked.stdout);
  f.git("-C", nested, "update-index", "--assume-unchanged", "chosen");
  writeFileSync(join(nested, "chosen"), "unreviewed");
  assert.equal(f.git("-C", nested, "show", "HEAD:chosen"), "before");
  assert.equal(f.git("-C", nested, "status", "--porcelain"), "");
  const body = "Changed chosen. Tests passed.";
  const path = join(f.dir, "body");
  writeFileSync(path, body);
  const digest = createHash("sha256").update(body).digest("hex");
  const results = [
    run("tree", target, base, "chosen"),
    run("publish", target, base, JSON.parse(checked.stdout).tree, "[Chore] state 1", path, digest, "chosen"),
  ];
  for (const result of results) {
    assert.equal(result.status, 1, result.stdout);
    assert.equal(JSON.parse(result.stdout).ok, false);
    assert.match(JSON.parse(result.stdout).detail, /nested.*chosen/);
    assert.match(JSON.parse(result.stdout).status, /nested/);
  }
  assert.deepEqual(results.map(result => JSON.parse(result.stdout).stage), ["tree", "preflight"]);
  assert.equal(f.git("-C", worktree, "rev-parse", "HEAD"), base);
  assert.equal(f.remote("branch", "--list", branch), "");
  assert.equal(f.git("-C", nested, "ls-files", "-v", "chosen"), "h chosen");
});
