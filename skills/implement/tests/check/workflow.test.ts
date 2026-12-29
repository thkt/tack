import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  implementAndFinalize,
  accepted,
  acceptAndFinalize,
  finalize,
  judging,
  allStates,
  runLaunch,
  assertSucceeded,
  checkedPackage,
  assertStopped,
  baseOf,
  callOf,
  CLEAN,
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
} from "../fixtures/launcher.ts";
import { assertChildEnded, BACKGROUND_CHILD } from "../fixtures/process.ts";
import { publicationReply, bodyText, writeBody } from "../fixtures/publish.ts";

import {
  MANIFEST,
  checking,
  checkCalls,
  checksOf,
  assertOneCommitOnBase,
} from "./fixture.ts";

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
    const result = implementAndFinalize(f);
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
    assert.equal(check.tree, headOf(f, "HEAD^{tree}"));
  });
}

test("adding the missing lockfile during implementation enables the check on the new tree", () => {
  const { "bun.lock": lock, ...files } = checkedPackage("echo checked");
  const f = checking(files, "bun");
  fakeClaude(f, `echo '${lock}' > bun.lock\n` + SESSION_CHANGE + SESSION_REPLY);
  const result = implementAndFinalize(f);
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
      assert.equal(implementAndFinalize(f).status, 0, label);
    }
    assert.equal(
      Object.hasOwn(launchRecord(worktreeOf(f)), "checks"),
      false,
      label,
    );
    assert.deepEqual(checkCalls(f), [], label);
    if (!files) assertSucceeded(acceptAndFinalize(f));
    assertOneCommitOnBase(f);
  }
});

const success =
  "launch.ts: `check:feedback` passed for the reviewed tree (exit code 0).";

function assertReviewBoundary(f: Fixture): void {
  for (const side of ["self", "independent"]) {
    const { stdin } = callOf(f, side);
    assert.ok(!stdin.includes(success), side);
    assert.doesNotMatch(stdin, /private-check/);
  }
}

test("only publication reports final check success, separately from unverified work", () => {
  const f = checking();
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  assert.deepEqual(checkCalls(f), []);
  const check = {
    tree: (launchRecord(worktreeOf(f)).integration as { tree: string }).tree,
    isolated: true,
    outcome: "passed",
    exit_code: 0,
    n: 1,
  };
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
  assertReviewBoundary(f);
  assertSucceeded(finalize(f));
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
  assertStopped(writeBody(f), "check-unverified");
});

for (const [label, change] of Object.entries({
  missing: null,
  stale: { tree: "other" },
  failed: { outcome: "failed", action: "continue" },
  inconsistent: { exit_code: 1 },
})) {
  test(`review evidence excludes the ${label} latest check`, () => {
    const f = accepted();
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
    assertReviewBoundary(f);
    if (label === "failed") assertStopped(writeBody(f), "not-accepted");
    else if (label === "inconsistent")
      assertStopped(writeBody(f), "check-unverified");
    else assert.ok(!bodyText(f).includes(success));
  });
}

test("rejected and repaired candidates stay uncommitted until the accepted tree passes isolation", () => {
  const f = checking();
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  const base = baseOf(f);
  assert.equal(headOf(f), base);
  fakeReviewer(f, REJECTED);
  assertSucceeded(review(f));
  assertStopped(finalize(f), "not-accepted");
  fakeRepairer(f, EDIT_FILE + REPAIR_REPLY);
  assertSucceeded(repair(f));
  assert.equal(headOf(f), base);
  assert.deepEqual(checkCalls(f), []);
  fakeReviewer(f, BOTH_OPEN);
  assertSucceeded(review(f));
  assertReviewBoundary(f);
  fakeRepairer(f, REPAIR_REPLY);
  assertSucceeded(repair(f));
  assert.deepEqual(checkCalls(f), []);
  fakeReviewer(f, {
    self: { reply: judging("self-3", allStates("fixed")) },
    independent: { reply: judging("ind-3", allStates("fixed")) },
  });
  const accepted = assertSucceeded(review(f));
  assertReviewBoundary(f);
  assertStopped(writeBody(f), "check-unverified");
  assert.equal(headOf(f), base);
  assert.deepEqual(checkCalls(f), []);
  assertSucceeded(runLaunch(f));
  assertOneCommitOnBase(f);
  assert.equal(headOf(f, "HEAD^{tree}"), accepted.tree);
  assert.equal(checksOf(f)[0].tree, accepted.tree);
  assert.deepEqual(
    git(worktreeOf(f), "diff", "--name-only", base, "HEAD").split("\n"),
    ["CHANGE.md", "README.md"],
  );
  assertSucceeded(runLaunch(f));
  assert.deepEqual(checkCalls(f), ["run check:feedback"]);
});

test("a passed check with a nonzero exit code cannot authorize a commit", () => {
  const f = checking();
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  const { tree } = assertSucceeded(implementAt(f));
  fakeReviewer(f, CLEAN);
  assertSucceeded(review(f));
  rewriteLaunch(f, (stored) => ({
    ...stored,
    checks: [{ tree, isolated: true, outcome: "passed", exit_code: 1 }],
  }));
  assert.equal(
    outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) }))
      .review_check,
    null,
  );
  assertStopped(runLaunch(f), "check-unverified");
  assert.equal(headOf(f), baseOf(f));
});
