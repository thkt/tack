import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  assertStopped,
  assertSucceeded,
  checkedPackage,
  CLEAN_REVIEWS,
  commitToBase,
  fakeGh,
  fakeGit,
  fakeRounds,
  fixture,
  git,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchEnv,
  launchRecord,
  prepare,
  remotesOf,
  REPO_REPLY,
  run,
  SCRIPT,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("two repositories run issue 42 concurrently and resume their own checked commits", async () => {
  const targets = ["orders", "admin"].map((name) => {
    const f = fixture();
    const repository = "owner/" + name;
    const url = "https://github.com/" + repository;
    fakeGit(f, remotesOf("origin", url + ".git"));
    fakeGh(
      f,
      { ...ISSUE_REPLY, url: url + "/issues/42" },
      { ...REPO_REPLY, nameWithOwner: repository },
    );
    commitToBase(f, {
      ...checkedPackage("grep -qx " + name + " target.txt"),
      ".gitignore": "node_modules\n",
    });
    writeFileSync(join(f.repo, "README.md"), "unfinished " + name);
    git(f.root, "init", "-q");
    writeFileSync(join(f.root, "parent"), name);
    const start = [
      "start",
      url + "/issues/42",
      "--repo",
      f.repo,
      "--no-publish",
    ];
    const plan = assertSucceeded(run(f, start));
    fakeRounds(f, {
      implement: [{ ...IMPLEMENTED, files: { "target.txt": name + "\n" } }],
      ...CLEAN_REVIEWS,
    });
    return {
      f,
      name,
      repository,
      start,
      args: (plan.next as { args: string[] }).args,
    };
  });
  const results = await Promise.all(
    targets.map(({ f, args }) =>
      promisify(execFile)(
        process.execPath,
        [SCRIPT, ...args, "--require-check"],
        { cwd: f.root, env: launchEnv(f) },
      ),
    ),
  );
  for (const [i, { f, name, repository, start }] of targets.entries()) {
    const path = worktreeOf(f);
    const plan = assertSucceeded(run(f, start));
    assert.equal(plan.existing, true);
    assert.equal(plan.worktree, path);
    const stored = launchRecord(path);
    assert.equal(stored.repository, repository);
    assert.equal(stored.branch, git(path, "branch", "--show-current"));
    assert.equal(JSON.parse(results[i].stdout).summary.review_check, "passed");
    assert.equal(git(path, "show", "HEAD:target.txt"), name);
    assert.equal(
      readFileSync(join(f.repo, "README.md"), "utf8"),
      "unfinished " + name,
    );
    assert.equal(readFileSync(join(f.root, "parent"), "utf8"), name);
    assert.equal(git(f.repo, "rev-parse", "HEAD"), stored.base);
  }
});

test("legacy resume rejects a second candidate or changed origin without changing the record", () => {
  const f = fixture();
  assertSucceeded(prepare(f));
  const old = join(f.repo, ".claude/worktrees/implement-42");
  mkdirSync(join(f.repo, ".claude/worktrees"), { recursive: true });
  git(f.repo, "worktree", "move", worktreeOf(f), old);
  const before = launchRecord(old);
  const start = ["start", "42", "--repo", f.repo];
  assert.equal(assertSucceeded(run(f, start)).worktree, old);
  fakeGit(f, remotesOf("origin", "https://github.com/other/repo.git"));
  assertStopped(run(f, ["resume", old]), "confirmation-mismatch");
  fakeGit(f, remotesOf("origin", "https://github.com/owner/repo.git"));
  mkdirSync(worktreeOf(f), { recursive: true });
  assertStopped(run(f, start), "confirmation-mismatch");
  assertStopped(run(f, ["resume", old]), "confirmation-mismatch");
  assert.deepEqual(launchRecord(old), before);
});

test("an empty child cannot prepare or start in its parent repository", () => {
  const f = fixture();
  const repo = join(f.repo, "empty");
  mkdirSync(repo);
  const refs = git(f.repo, "show-ref");
  assertStopped(run(f, ["start", "42", "--repo", repo]), "repo-unreadable");
  assertStopped(
    run(f, { action: "prepare", repo, issue: 42 }),
    "repo-unreadable",
  );
  assert.equal(git(f.repo, "show-ref"), refs);
});
