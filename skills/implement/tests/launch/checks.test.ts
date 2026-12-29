import assert from "node:assert/strict";
import { mkdirSync, unlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fakePublishGh, ghCallsOf } from "../publish/fixture.ts";
import {
  finalize,
  assertPlan,
  CLEAN_RUN,
  assertStopped,
  assertSucceeded,
  checkedPackage,
  CLEAN_REVIEWS,
  commitToBase,
  verifiedWork,
  fakeRounds,
  fixture,
  git,
  launchRecord,
  prepare,
  rewriteLaunch,
  review,
  run,
  useLaunchFixture,
  worktreeOf,
  type Fixture,
} from "../fixtures/launcher.ts";
import { submitBody } from "../fixtures/publish.ts";
import { inspect } from "../../scripts/inspect.ts";
import { setup } from "../verification/fixtures/setup.ts";

useLaunchFixture();

function unconfirmed(f: Fixture) {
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

test("resume refuses a record without independent verification before starting work", () => {
  const f = fixture();
  assertSucceeded(prepare(f));
  rewriteLaunch(f, ({ verification: _, ...incomplete }) => incomplete);
  const worktree = worktreeOf(f);
  const before = launchRecord(worktree);
  assertStopped(run(f, ["resume", worktree]), "confirmation-mismatch");
  assert.deepEqual(launchRecord(worktree), before);
});

test("a missing isolation result requires checking again without recreating the draft", () => {
  const f = fixture();
  commitToBase(f, {
    ...checkedPackage("echo passed"),
    ".gitignore": "node_modules\n",
  });
  fakeRounds(f, CLEAN_RUN);
  const worktree = worktreeOf(f);
  const plan = assertPlan(run(f, ["start", "42", "--repo", f.repo]));
  const request = assertSucceeded(
    run(f, [...plan.next.args, "--require-check"]),
  );
  const resume = () => assertSucceeded(run(f, ["resume", worktree]));
  const prior = unconfirmed(f);
  const again = resume();
  assert.deepEqual(again.next, request.next);
  assert.equal(launchRecord(worktree).publication_digest, undefined);
  const checks = launchRecord(worktree).checks as {
    isolated: boolean;
    tree: string;
  }[];
  assert.deepEqual(checks[0], prior);
  assert.equal(checks[1]?.isolated, true);
  assert.equal(checks[1].tree, prior.tree);
  fakePublishGh(f);
  assertSucceeded(submitBody(f, again));
  const saved = launchRecord(worktree);
  const publication = launchRecord(worktree).publication;
  unconfirmed(f);
  assert.equal(launchRecord(worktree).check_required, true);
  resume();
  assert.deepEqual(launchRecord(worktree).publication, publication);
  assert.deepEqual(
    launchRecord(worktree).publication_digest,
    saved.publication_digest,
  );
  assert.equal(ghCallsOf(f, "create").length, 1);
});

test("an interrupted review completes before retrying final verification", () => {
  const { f, start, resume, worktree } = setup(
    {
      self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
      independent: [{ reply: "not json" }, ...CLEAN_REVIEWS.independent],
    },
    true,
  );
  assertStopped(start(), "review-failed");
  const interrupted = launchRecord(worktree);
  assert.equal(interrupted.checks, undefined);
  assert.equal(git(worktree, "rev-parse", "HEAD"), interrupted.base);
  const check = unconfirmed(f);
  const result = assertSucceeded(resume());
  assert.equal(
    (result.summary as Record<string, unknown>).review_check,
    "passed",
  );
  const checks = launchRecord(worktree).checks as { isolated: boolean }[];
  assert.deepEqual(checks[0], check);
  assert.equal(checks[1]?.isolated, true);
  const committed = git(worktree, "rev-parse", "HEAD^{tree}");
  const stored = launchRecord(worktree);
  assert.equal((stored.reviews as { tree: string }[])[0].tree, committed);
  assert.equal((stored.checks as { tree: string }[])[1].tree, committed);
  assert.equal(git(worktree, "rev-parse", "HEAD^"), interrupted.base);
});

test("failed isolation after acceptance remains recoverable without authorizing commit", () => {
  const f = fixture();
  commitToBase(f, {
    ...checkedPackage("sh check.sh"),
    ".gitignore": "node_modules\n",
    "check.sh":
      'if test -f "$LOGS/recheck"; then bun -e \'require("hidden-only")\'; fi\n',
  });
  verifiedWork(f);
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    continue: [{ reply: { session_id: "s-1", result: "ready" } }],
  });
  const prior = unconfirmed(f);
  mkdirSync(join(f.root, "node_modules/hidden-only"), { recursive: true });
  writeFileSync(
    join(f.root, "node_modules/hidden-only/index.js"),
    "module.exports = 1;",
  );
  writeFileSync(join(f.logs, "recheck"), "yes");
  assertSucceeded(review(f));
  assertStopped(finalize(f), "check-failed");
  const stored = launchRecord(worktreeOf(f));
  const checks = stored.checks as Record<string, unknown>[];
  assert.deepEqual(checks[0], prior);
  assert.ok(!("stage" in checks[1]));
  const summary = inspect({ worktree: worktreeOf(f) });
  assert.deepEqual(summary.last_check, checks.at(-1));
  assert.equal(checks[1].outcome, "failed");
  assert.equal((stored.reviews as unknown[]).length, 1);
  assert.equal(git(worktreeOf(f), "rev-parse", "HEAD"), stored.base);
  assert.equal(checks[1].action, "implement");
  unlinkSync(join(f.logs, "recheck"));
  const worktree = worktreeOf(f);
  assertSucceeded(run(f, ["resume", worktree, "--recover", "continue"]));
  assertSucceeded(finalize(f));
  const recovered = launchRecord(worktree).checks as Record<string, unknown>[];
  assert.equal(recovered.at(-1)?.isolated, true);
  assert.equal(recovered.at(-1)?.outcome, "passed");
});
