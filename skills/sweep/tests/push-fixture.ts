/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

export function setupLinked(t: TestContext, files: Record<string, string>, stale = false) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), "sweep-push-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "work ");
  let cwd = source;
  const bare = join(dir, "origin.git");
  mkdirSync(cwd);
  const env: NodeJS.ProcessEnv = {
    ...process.env, PATH: dir + ":" + fileURLToPath(new URL("../scripts", import.meta.url)) + ":" + process.env.PATH, BARE: bare, GH_HOST: "github.com",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_SSH_VARIANT: "ssh", GIT_SSH_COMMAND: "fake-ssh",
  };
  for (const key of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_NO_REPLACE_OBJECTS", "GH_REPO"]) delete env[key];
  writeFileSync(join(dir, "gh"), `#!/bin/sh
[ "$1" = repo ] || exit 1
echo '{"nameWithOwner":"team/project","id":"R1","defaultBranchRef":{"name":"main"},"url":"https://github.com/team/project"}'
`, { mode: 0o755 });
  writeFileSync(join(dir, "fake-ssh"), `#!/bin/sh
case "$*" in
  *git-upload-pack*) exec git-upload-pack "$BARE" ;;
  *git-receive-pack*) exec git-receive-pack "$BARE" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trimEnd();
  git("init", "-b", "main");
  git("config", "user.name", "Review");
  git("config", "user.email", "review@example.org");
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), content);
  }
  git("add", ".");
  git("commit", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("clone", "--bare", ".", bare);
  git("remote", "add", "origin", "git@github.com:team/project.git");
  const branch = "refactor/sweep-dead";
  const script = fileURLToPath(new URL("../scripts/publish.ts", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: "utf8" });
  if (stale) git("update-ref", "refs/remotes/origin/" + branch, base);
  const started = run("start", branch);
  assert.equal(started.status, 0, started.stdout);
  const { target, worktree } = JSON.parse(started.stdout);
  cwd = worktree;
  const tree = (...paths: string[]) => run("tree", target, base, ...paths);
  const remote = (...args: string[]) => git("--git-dir", bare, ...args);
  const inspect = (path: string): { path: string; index?: string; head?: string; flag?: string }[] => {
    const result = spawnSync(process.execPath, [script, "inspect"], { cwd: path, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return JSON.parse(result.stdout).excluded;
  };
  return { git, remote, cwd, source, branch, base, tree, target, run, dir, inspect };
}

export function setupPush(t: TestContext, stale = false) {
  const file = "[id].ts";
  const fixture = setupLinked(t, { [file]: "before" }, stale);
  const { cwd, tree, target, base, run, dir } = fixture;
  writeFileSync(join(cwd, file), "after");
  const checked = tree(file);
  assert.equal(checked.status, 0, checked.stdout);
  const body = "Removed unused code. Tests passed.";
  const path = join(dir, "body");
  writeFileSync(path, body);
  const digest = createHash("sha256").update(body).digest("hex");
  const publish = () => run("publish", target, base, JSON.parse(checked.stdout).tree, "[Chore] dead 1", path, digest, file);
  return { ...fixture, publish };
}
