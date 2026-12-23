import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fakePublishGh, ghCallsOf } from "./_publish-fixture.ts";
import {
  assertStopped,
  assertSucceeded,
  checkedPackage,
  CLEAN_REVIEWS,
  commitToBase,
  fakeClaude,
  fakeRounds,
  fixture,
  IMPLEMENTED,
  git,
  implementAt,
  launchRecord,
  prepare,
  rewriteLaunch,
  run,
  SESSION_CHANGE,
  SESSION_REPLY,
  useLaunchFixture,
  worktreeOf,
  type Fixture,
} from "./_launch-fixture.ts";
import { setup } from "./_verification.ts";

useLaunchFixture();

function legacy(f: Fixture) {
  const tree = git(worktreeOf(f), "rev-parse", "HEAD^{tree}");
  const check = { tree, outcome: "passed", exit_code: 0, n: 1 };
  rewriteLaunch(f, (stored) => ({ ...stored, checks: [check] }));
  return check;
}

test("a redirected sibling refuses creation without leaving a branch", () => {
  const f = fixture();
  symlinkSync(f.logs, f.repo + "-worktrees");
  const before = git(f.repo, "show-ref");
  assertStopped(prepare(f), "confirmation-mismatch");
  assert.equal(git(f.repo, "show-ref"), before);
  assert.equal(
    git(f.repo, "worktree", "list", "--porcelain").split("worktree ").length,
    2,
  );
});

test("legacy layout rechecks a pre-review success without verification or a required check", () => {
  const f = fixture();
  commitToBase(f, {
    ...checkedPackage("echo passed"),
    ".gitignore": "node_modules\n",
  });
  assertSucceeded(prepare(f));
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  const check = legacy(f);
  const old = join(f.repo, ".claude/worktrees/implement-42");
  mkdirSync(join(f.repo, ".claude/worktrees"), { recursive: true });
  git(f.repo, "worktree", "move", worktreeOf(f), old);
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(run(f, ["resume", old, "--no-publish"]));
  const { checks, reviews } = launchRecord(old);
  assert.deepEqual((checks as unknown[])[0], check);
  assert.equal((checks as { isolated: boolean }[])[1]?.isolated, true);
  assert.equal(
    (reviews as { review_check: string }[])[0].review_check,
    "passed",
  );
});

test("legacy accepted and published checks are replaced on the same tree without recreating the draft", () => {
  const f = fixture();
  commitToBase(f, {
    ...checkedPackage("echo passed"),
    ".gitignore": "node_modules\n",
  });
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
  const worktree = worktreeOf(f);
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo]));
  const first = assertSucceeded(
    run(f, [...(plan.next as { args: string[] }).args, "--require-check"]),
  );
  const resume = () => run(f, ["resume", worktree]);
  assert.ok(first.body_digest);
  const saved = launchRecord(worktree);
  const prior = legacy(f);
  const again = assertSucceeded(resume());
  assert.equal(again.body_digest, first.body_digest);
  assert.deepEqual(
    launchRecord(worktree).publication_body,
    saved.publication_body,
  );
  const checks = launchRecord(worktree).checks as {
    isolated: boolean;
    tree: string;
  }[];
  assert.deepEqual(checks[0], prior);
  assert.equal(checks[1]?.isolated, true);
  assert.equal(checks[1].tree, prior.tree);
  fakePublishGh(f);
  assertSucceeded(run(f, (again.next as { args: string[] }).args));
  const publications = launchRecord(worktree).publications;
  legacy(f);
  assert.equal(launchRecord(worktree).check_required, true);
  assertSucceeded(resume());
  assert.deepEqual(launchRecord(worktree).publications, publications);
  assert.deepEqual(
    launchRecord(worktree).publication_body,
    saved.publication_body,
  );
  assert.equal(ghCallsOf(f, "create").length, 1);
});

test("an interrupted review with verification rechecks before retrying the panel", () => {
  const { f, start, resume, worktree } = setup(
    {
      self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
      independent: [{ reply: "not json" }, ...CLEAN_REVIEWS.independent],
    },
    true,
  );
  assertStopped(start(), "review-failed");
  const check = legacy(f);
  const result = assertSucceeded(resume());
  assert.equal(
    (result.summary as Record<string, unknown>).review_check,
    "passed",
  );
  const checks = launchRecord(worktree).checks as { isolated: boolean }[];
  assert.deepEqual(checks[0], check);
  assert.equal(checks[1]?.isolated, true);
});

test("a legacy pass cannot authorize review after isolated failure", () => {
  const f = fixture();
  commitToBase(f, {
    ...checkedPackage("sh check.sh"),
    ".gitignore": "node_modules\n",
    "check.sh":
      'if test -f "$LOGS/recheck"; then bun -e \'require("hidden-only")\'; fi\n',
  });
  assertSucceeded(prepare(f));
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  const prior = legacy(f);
  mkdirSync(join(f.root, "node_modules/hidden-only"), { recursive: true });
  writeFileSync(
    join(f.root, "node_modules/hidden-only/index.js"),
    "module.exports = 1;",
  );
  writeFileSync(join(f.logs, "recheck"), "yes");
  assertStopped(run(f, ["resume", worktreeOf(f)]), "check-failed");
  const stored = launchRecord(worktreeOf(f));
  const checks = stored.checks as Record<string, unknown>[];
  assert.deepEqual(checks[0], prior);
  assert.equal(checks[1].stage, "isolated");
  assert.equal(checks[1].outcome, "failed");
  assert.equal(stored.reviews, undefined);
});
