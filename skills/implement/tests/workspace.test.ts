import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  exactRoot,
  workspaceOf,
  workspacePaths,
  sourceOf,
} from "../scripts/workspace.ts";

test("independent targets keep same issue separate and reject inherited Git roots", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "workspace-"));
  try {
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
      const [fresh, legacy] = workspacePaths(repo, 42);
      mkdirSync(fresh, { recursive: true });
      assert.equal(workspaceOf(repo, 42), null);
      assert.equal(spawnSync("git", ["init", "-q", fresh]).status, 0);
      assert.equal(workspaceOf(repo, 42, "resume"), null);
      mkdirSync(legacy, { recursive: true });
      assert.equal(workspaceOf(repo, 42), null);
      assert.equal(sourceOf(legacy), repo);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("legacy and sibling worktrees retain their own clone and refuse competing candidates", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "workspace-resume-"));
  const run = (repo: string, ...args: string[]) => {
    const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  try {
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
      const [fresh, legacy] = workspacePaths(repo, 42);
      run(repo, "worktree", "add", "-qb", "legacy-42", legacy);
      assert.equal(workspaceOf(repo, 42), legacy);
      assert.equal(workspaceOf(repo, 42, "resume"), legacy);
      const before = spawnSync("git", ["status", "--porcelain"], {
        cwd: repo,
        encoding: "utf8",
      }).stdout;
      run(repo, "worktree", "add", "-qb", "new-42", fresh);
      assert.equal(workspaceOf(repo, 42), null);
      assert.equal(
        spawnSync("git", ["status", "--porcelain"], {
          cwd: repo,
          encoding: "utf8",
        }).stdout,
        before,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
