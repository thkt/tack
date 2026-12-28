import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertSucceeded,
  checkedPackage,
  assertChildEnded,
  BACKGROUND_CHILD,
  assertStopped,
  baseOf,
  publicationReply,
  bodyText,
  callOf,
  CLEAN,
  writeBody,
  BOTH_OPEN,
  EDIT_FILE,
  fakeClaude,
  fakeRepairer,
  fakeReviewer,
  type Fixture,
  git,
  implemented,
  launchRecord,
  outputOf,
  REJECTED,
  repair,
  REPAIR_REPLY,
  review,
  rewriteLaunch,
  run,
  SESSION_CHANGE,
  SESSION_REPLY,
  implementAt,
  headOf,
  worktreeOf,
  useLaunchFixture,
} from "../fixtures/_launch-fixture.ts";

import {
  MANIFEST,
  checking,
  checkExits,
  checkCalls,
  checksOf,
  assertOneCommitOnBase,
} from "./_check.ts";

useLaunchFixture();

for (const [runner, lock] of [
  ["npm", "package-lock.json"],
  ["bun", "bun.lock"],
] as const) {
  test(`after a session that does not commit, ${runner} checks the worktree before one commit on the base`, async () => {
    const f = checking(
      runner === "bun"
        ? checkedPackage("echo checked")
        : { "package.json": MANIFEST, [lock]: "{}\n" },
      runner,
      BACKGROUND_CHILD,
    );
    fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
    const result = implementAt(f);
    await assertChildEnded(f);
    assert.equal(result.status, 0, result.stdout);
    assert.deepEqual(checkCalls(f), ["run check:feedback"]);
    assert.equal(
      readFileSync(join(f.logs, "check-cwd"), "utf8").trim(),
      git(worktreeOf(f), "rev-parse", "--show-toplevel"),
    );
    assertOneCommitOnBase(f);
    const [check] = checksOf(f);
    assert.deepEqual(Object.keys(check).sort(), [
      "at",
      "development",
      "exit_code",
      "isolated",
      "log_tail",
      "n",
      "outcome",
      "tree",
    ]);
    assert.equal(check.n, 1);
    assert.equal(check.outcome, "passed");
    assert.equal(check.exit_code, 0);
    assert.equal(check.tree, outputOf(result).tree);
  });
}

test("adding the missing lockfile during implementation enables the check on the new tree", () => {
  const { "bun.lock": lock, ...files } = checkedPackage("echo checked");
  const f = checking(files, "bun");
  fakeClaude(f, `echo '${lock}' > bun.lock\n` + SESSION_CHANGE + SESSION_REPLY);
  const result = implementAt(f);
  assert.equal(result.status, 0, result.stdout);
  const [check] = checksOf(f);
  assert.equal(check.outcome, "passed");
  assert.equal(check.tree, headOf(f, "HEAD^{tree}"));
});

test("in a repository without a check:feedback script or without a lockfile, launch.ts commits without running a check and writes no checks", () => {
  const cases: [string, Record<string, string> | null][] = [
    ["no package.json", null],
    ["no lockfile", { "package.json": MANIFEST }],
    [
      "no check:feedback script",
      {
        "package.json": '{"scripts":{"check":"exit 1"}}\n',
        "package-lock.json": "{}\n",
      },
    ],
  ];
  for (const [label, files] of cases) {
    const f = files ? checking(files) : implemented();
    if (files) {
      fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
      assert.equal(implementAt(f).status, 0, label);
    }
    assert.equal(
      Object.hasOwn(launchRecord(worktreeOf(f)), "checks"),
      false,
      label,
    );
    assert.deepEqual(checkCalls(f), [], label);
    assertOneCommitOnBase(f);
  }
});

const success =
  "launch.ts: `check:feedback` passed for the reviewed tree (exit code 0).";

function assertReviewEvidence(f: Fixture, passed: boolean): void {
  for (const side of ["self", "independent"]) {
    const { stdin } = callOf(f, side);
    assert.equal(stdin.includes(success), passed, side);
    assert.doesNotMatch(stdin, /private-check|run the targeted tests/);
    assert.match(stdin, /Do not .*rerun.*writ/);
    if (passed) assert.match(stdin, /do not .*handoff/i);
    else assert.match(stdin, /No confirmed .*check:feedback/);
  }
}

test("review evidence separates a successful local check from unverified work in both prompts and the body", () => {
  const f = checking();
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  const [check] = checksOf(f);
  rewriteLaunch(f, (stored) => ({
    ...stored,
    checks: [
      { ...check, command: "private-check", log_tail: "/private-check/log" },
    ],
  }));
  const gap = "Individual test, fault injection, experiment and CI unverified.";
  const followUp = "Run the individual test and fault injection experiment.";
  const structured_output = { findings: [], verified: gap };
  const publication = {
    body: `${gap}\n\n## Remaining work and owners\n\n${followUp}`,
  };
  fakeReviewer(f, {
    self: CLEAN.self,
    independent: { reply: { ...CLEAN.independent.reply, structured_output } },
  });
  assertSucceeded(review(f));
  assertReviewEvidence(f, true);
  publicationReply(f, () => publication);
  const text = bodyText(f);
  assert.ok(text.includes(success));
  assert.ok(text.includes(gap));
  assert.ok(text.includes(followUp));
  assert.equal(text.split(success).length, 2);
  assert.doesNotMatch(text, /private-check/);
  rewriteLaunch(f, (stored) => ({
    ...stored,
    checks: [check, { ...check, tree: "other" }],
  }));
  assert.ok(!bodyText(f).includes(success));
});

for (const [label, change] of Object.entries({
  missing: null,
  stale: { tree: "other" },
  failed: { outcome: "failed", action: "continue" },
  inconsistent: { exit_code: 1 },
})) {
  test(`review evidence excludes the ${label} latest check`, () => {
    const f = implemented();
    const passed = {
      tree: headOf(f, "HEAD^{tree}"),
      outcome: "passed",
      exit_code: 0,
      isolated: true,
    };
    if (change)
      rewriteLaunch(f, (stored) => ({
        ...stored,
        checks: [passed, { ...passed, ...change }],
      }));
    fakeReviewer(f, CLEAN);
    assertSucceeded(review(f));
    assertReviewEvidence(f, false);
    if (label === "failed") assertStopped(writeBody(f), "not-accepted");
    else if (label === "inconsistent")
      assertStopped(writeBody(f), "check-unverified");
    else assert.ok(!bodyText(f).includes(success));
  });
}

test("review evidence does not carry the previous success to a repaired tree", () => {
  const f = checking();
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  fakeReviewer(f, REJECTED);
  assertSucceeded(review(f));
  const prior = checksOf(f);
  fakeRepairer(f, EDIT_FILE + REPAIR_REPLY);
  assertSucceeded(repair(f));
  rewriteLaunch(f, (stored) => ({ ...stored, checks: prior }));
  fakeReviewer(f, BOTH_OPEN);
  const failure = assertStopped(review(f), "check-unverified");
  assert.match(String(failure.detail), /passing check/);
  assert.deepEqual(checksOf(f), prior);
});

test("a repair amends the one commit on the base, and a later turn on the same tree does not run the passed check again", () => {
  const f = checking();
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  const implementedCommit = headOf(f);
  fakeReviewer(f, REJECTED);
  assertSucceeded(review(f));

  fakeRepairer(f, EDIT_FILE + REPAIR_REPLY);
  assertSucceeded(repair(f));
  assertOneCommitOnBase(f);
  assert.notEqual(headOf(f), implementedCommit);
  assert.deepEqual(
    git(worktreeOf(f), "diff", "--name-only", baseOf(f), "HEAD").split("\n"),
    ["CHANGE.md", "README.md"],
  );
  assert.equal(checkCalls(f).length, 2);

  fakeReviewer(f, BOTH_OPEN);
  assertSucceeded(review(f));
  assertReviewEvidence(f, true);
  const repairedCommit = headOf(f);
  fakeRepairer(f, REPAIR_REPLY);
  assertSucceeded(repair(f));
  assert.equal(checkCalls(f).length, 2);
  assert.equal(checksOf(f).length, 2);
  assert.equal(headOf(f), repairedCommit);
});

test("a passed check with a nonzero exit code cannot skip verification on the same tree", () => {
  const f = checking();
  checkExits(f, [0, 2]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  fakeReviewer(f, REJECTED);
  assertSucceeded(review(f));
  const [passed] = checksOf(f);
  rewriteLaunch(f, (stored) => ({
    ...stored,
    checks: [{ ...passed, exit_code: 1 }],
  }));
  assert.equal(
    outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) }))
      .review_check,
    null,
  );

  fakeRepairer(f, REPAIR_REPLY);
  assertStopped(repair(f), "check-failed");
  const [, retried] = checksOf(f);
  assert.equal(retried.tree, passed.tree);
  assert.equal(retried.exit_code, 2);
});
