import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, mkdirSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  exactRoot,
  workspaceOf,
  sourceOf,
} from "../../scripts/launch/workspace.ts";

test("independent targets keep same issue separate and reject inherited Git roots", () => {
  using directory = mkdtempDisposableSync(
    join(realpathSync(tmpdir()), "workspace-"),
  );
  const root = directory.path;
  for (const name of ["app", "api"]) {
    const repo = join(root, name);
    mkdirSync(repo);
    assert.equal(spawnSync("git", ["init", "-q", repo]).status, 0);
    const path = workspaceOf(repo, 42)!;
    assert.equal(workspaceOf(repo, 42, "resume"), null);
    assert.equal(path, join(root, name + "-worktrees", "implement-42"));
    assert.equal(sourceOf(path), repo);
    mkdirSync(join(repo, "empty"));
    assert.equal(exactRoot(join(repo, "empty")), null);
    assert.equal(exactRoot(repo + "\0"), null);
    assert.notEqual(exactRoot(repo), null);
    const fresh = workspaceOf(repo, 42)!;
    mkdirSync(fresh, { recursive: true });
    assert.equal(workspaceOf(repo, 42), null);
    assert.equal(spawnSync("git", ["init", "-q", fresh]).status, 0);
    assert.equal(workspaceOf(repo, 42, "resume"), null);
  }
});

test("sibling worktrees retain their own clone", () => {
  using directory = mkdtempDisposableSync(
    join(realpathSync(tmpdir()), "workspace-resume-"),
  );
  const root = directory.path;
  const run = (repo: string, ...args: string[]) => {
    const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  for (const name of ["app", "api", "space and\nnewline"]) {
    const repo = join(root, name);
    mkdirSync(repo);
    run(repo, "init", "-q");
    run(
      repo,
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "--allow-empty",
      "-qm",
      "initial",
    );
    const fresh = workspaceOf(repo, 42)!;
    const before = spawnSync("git", ["status", "--porcelain"], {
      cwd: repo,
      encoding: "utf8",
    }).stdout;
    run(repo, "worktree", "add", "-qb", "new-42", fresh);
    assert.equal(workspaceOf(repo, 42, "resume"), fresh);
    assert.equal(
      spawnSync("git", ["status", "--porcelain"], {
        cwd: repo,
        encoding: "utf8",
      }).stdout,
      before,
    );
  }
});
