/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { treeHash } from "../../_lib/gate_record.ts";
import {
  checkedPackage,
  agreedAfterChange,
  assertChildEnded,
  BACKGROUND_CHILD,
  assertStopped,
  baseOf,
  ASSESSMENTS,
  publicationReply,
  bodyText,
  callOf,
  CLEAN,
  writeBody,
  BOTH_OPEN,
  commitToBase,
  continueWork,
  EDIT_FILE,
  fakeClaude,
  fakeContinuer,
  fakeRepairer,
  fakeRereader,
  fakeReviewer,
  fakeRounds,
  FEATURE_TITLE,
  type Fixture,
  fixture,
  git,
  implemented,
  IMPLEMENTED,
  ISSUE,
  launchFile,
  launchRecord,
  assertSucceeded,
  outputOf,
  prepare,
  publishable,
  REJECTED,
  repair,
  REPAIRED,
  REPAIR_REPLY,
  REREAD_REPLY,
  review,
  rewriteLaunch,
  roundCalls,
  run,
  runLaunch,
  SESSION_CHANGE,
  SESSION_REPLY,
  CLEAN_REVIEWS,
  implementAt,
  headOf,
  type Turn,
  worktreeOf,
  reused,
  useLaunchFixture,
  logLines,
} from "./_launch-fixture.ts";

useLaunchFixture();

const MANIFEST = `${JSON.stringify({ name: "target", private: true, scripts: { "check:feedback": "echo checked" } })}\n`;

const INSTALL = { npm: "ci", bun: "install" };

const checking = reused(
  "checking",
  (
    files: Record<string, string> = {
      "package.json": MANIFEST,
      "package-lock.json": "{}\n",
    },
    runner: keyof typeof INSTALL = "npm",
    child: string = "",
  ): Fixture => {
    const f = fixture();
    commitToBase(f, files);
    writeFileSync(
      join(f.bin, runner),
      `#!/bin/sh
[ "$1" = "${INSTALL[runner]}" ] && exit 0
${runner === "bun" ? `[ "$1" = "run" ] || exec '${process.execPath}' "$@"\n` : ""}case "$PWD" in */tack-verify-*/repo) exit 0;; esac
pwd -P > "$LOGS/check-cwd"
printf '%s\\n' "$*" >> "$LOGS/check-calls"
n=$(wc -l < "$LOGS/check-calls" | tr -d ' ')
code=$( [ -f "$LOGS/check-exits" ] && sed -n "\${n}p" "$LOGS/check-exits")
${child}
echo "check $n started"
echo "lint error in src.ts on run $n" >&2
exit \${code:-0}
`,
      { mode: 0o755 },
    );
    assert.equal(prepare(f).status, 0);
    return f;
  },
);

const checkExits = (f: Fixture, codes: number[]): void =>
  writeFileSync(
    join(f.logs, "check-exits"),
    codes.map((code) => `${code}\n`).join(""),
  );

const checkCalls = (f: Fixture) => logLines(f, "check-calls");

const checksOf = (f: Fixture): Record<string, unknown>[] =>
  launchRecord(worktreeOf(f)).checks as Record<string, unknown>[];

const assertOneCommitOnBase = (f: Fixture): void => {
  assert.equal(headOf(f, "HEAD^"), baseOf(f));
  assert.equal(
    git(worktreeOf(f), "log", "-1", "--format=%s"),
    `${FEATURE_TITLE} (#${ISSUE})`,
  );
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "");
};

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
      "stage",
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

test("when check:feedback exits non-zero, implement stops with check-failed, commits nothing, and records a failed check with the output tail", () => {
  const f = checking();
  checkExits(f, [2]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  const out = assertStopped(implementAt(f), "check-failed", "resume");
  assert.match(String(out.detail), /check:feedback exited 2/);
  assert.equal(headOf(f), baseOf(f));
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "?? CHANGE.md");
  const checks = checksOf(f);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].outcome, "failed");
  assert.equal(checks[0].exit_code, 2);
  assert.match(String(out.detail), /last_check.log_tail/);
  assert.deepEqual(
    outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) })).last_check,
    checks[0],
  );
  assert.match(String(checks[0].log_tail), /check 1 started/);
  assert.match(String(checks[0].log_tail), /lint error in src\.ts on run 1/);
  assert.equal(
    typeof (launchRecord(worktreeOf(f)).implement as Record<string, unknown>)
      .at,
    "string",
  );
});

test("continue called directly after a failed check resumes the session with the check command, exit code, and output tail between the markers", () => {
  const f = checking();
  checkExits(f, [3]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertStopped(implementAt(f), "check-failed");
  fakeContinuer(
    f,
    `${EDIT_FILE}echo '{"type":"result","session_id":"s-1","result":"fixed","total_cost_usd":0.4,"duration_ms":800}'\n`,
  );
  const result = continueWork(f);
  assert.equal(result.status, 0, result.stdout);
  const stdin = readFileSync(join(f.logs, "continue-stdin"), "utf8");
  assert.ok(stdin.includes("`npm run check:feedback`"), stdin);
  assert.ok(stdin.includes("exit code 3"), stdin);
  assert.match(
    stdin,
    /\nCHECK_OUTPUT_BEGIN\ncheck 1 started\nlint error in src\.ts on run 1\nCHECK_OUTPUT_END\n/,
  );
  assert.deepEqual(
    checksOf(f).map((check) => check.outcome),
    ["failed", "passed"],
  );
  assertOneCommitOnBase(f);
});

const CONTINUED: Turn = {
  edit: true,
  reply: {
    session_id: "s-1",
    result: "continued",
    total_cost_usd: 0.4,
    duration_ms: 800,
  },
};

test("run calls continue after a failed check, and when the next check passes it commits, reviews, and completes", () => {
  const f = checking();
  checkExits(f, [1, 0]);
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    continue: [CONTINUED],
    ...CLEAN_REVIEWS,
  });
  const out = assertSucceeded(runLaunch(f));
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(
    (out.steps as Record<string, unknown>[]).map(({ action, ok, reason }) => [
      action,
      ok,
      reason,
    ]),
    [
      ["implement", false, "check-failed"],
      ["continue", true, undefined],
      ["review", true, undefined],
    ],
  );
  const continued = roundCalls(f).filter((call) => call.role === "continue");
  assert.equal(continued.length, 1);
  const stdin = readFileSync(join(f.logs, "continue-0-stdin"), "utf8");
  assert.match(
    stdin,
    /\nCHECK_OUTPUT_BEGIN\ncheck 1 started\nlint error in src\.ts on run 1\nCHECK_OUTPUT_END\n/,
  );
  assert.deepEqual(
    checksOf(f).map((check) => check.outcome),
    ["failed", "passed"],
  );
  assertOneCommitOnBase(f);
});

const actionsOf = (out: Record<string, unknown>) =>
  (out.steps as Record<string, unknown>[]).map(({ action }) => action);

const assertWaiting = (f: Fixture, detail: unknown): void => {
  const record = launchFile(f);
  const tree = treeHash(worktreeOf(f));
  const head = headOf(f);
  const repeated = assertStopped(runLaunch(f), "check-failed", "ask");
  assert.equal(repeated.detail, detail);
  assert.deepEqual(repeated.steps, []);
  assert.equal(launchFile(f), record);
  assert.equal(treeHash(worktreeOf(f)), tree);
  assert.equal(headOf(f), head);
};

const retryAndReview = (f: Fixture): void => {
  fakeRounds(f, { continue: [CONTINUED, CONTINUED], ...CLEAN_REVIEWS });
  const retry = continueWork(f);
  assert.equal(retry.status, 0, retry.stdout);
  assert.equal(checksOf(f).at(-1)?.outcome, "passed");
  const reviewed = outputOf(runLaunch(f));
  assert.deepEqual(actionsOf(reviewed), ["review"]);
  assert.equal(reviewed.verdict, "accepted");
};

const failedContinue = (f: Fixture, first = 1) => {
  checkExits(f, [first, 2]);
  fakeRounds(f, {
    implement: [first ? IMPLEMENTED : { reply: IMPLEMENTED.reply }],
    continue: [CONTINUED, CONTINUED],
  });
  if (first === 0) assertStopped(implementAt(f), "not-done");
  return assertStopped(runLaunch(f), "check-failed");
};

for (const first of [1, 0]) {
  test(`run waits after continue fails its check following an implement check that exited ${first}`, () => {
    const f = checking();
    const out = failedContinue(f, first);
    assert.deepEqual(
      (out.steps as Record<string, unknown>[]).map(({ action, reason }) => [
        action,
        reason,
      ]),
      [
        ...(first ? [["implement", "check-failed"]] : []),
        ["continue", "check-failed"],
      ],
    );
    assert.equal(headOf(f), baseOf(f));
    assertWaiting(f, out.detail);
    assert.deepEqual(
      checksOf(f).map(({ n, action }) => [n, action]),
      [
        [1, first ? "implement" : undefined],
        [2, "continue"],
      ],
    );
    assertStopped(publishable(f), "not-accepted");
    writeFileSync(join(worktreeOf(f), "README.md"), "edited while waiting");
    assertWaiting(f, out.detail);
    retryAndReview(f);
  });
}

test("run automatically continues after a failed repair check", () => {
  const f = checking();
  checkExits(f, [0, 1, 2]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assert.equal(implementAt(f).status, 0);
  fakeReviewer(f, REJECTED);
  assert.equal(review(f).status, 0);
  fakeRounds(f, { repair: [REPAIRED], continue: [CONTINUED] });
  const out = assertStopped(runLaunch(f), "check-failed");
  assert.deepEqual(actionsOf(out), ["repair", "continue"]);
  assert.deepEqual(
    checksOf(f).map(({ action }) => action),
    [undefined, "repair", "continue"],
  );
});

test("after agree, a failed reread check on the same tree gets an automatic correction", () => {
  const f = checking();
  failedContinue(f);
  agreedAfterChange(() => f);
  checkExits(f, [1, 2, 3, 0]);
  fakeRounds(f, {
    reread: [{ reply: CONTINUED.reply }],
    continue: [CONTINUED, CONTINUED],
    ...CLEAN_REVIEWS,
  });
  const out = outputOf(runLaunch(f));
  assert.deepEqual(actionsOf(out), ["reread", "continue", "review"]);
  assert.equal(out.verdict, "accepted");
  const [, continued, reread] = checksOf(f);
  assert.equal(reread.tree, continued.tree);
  assert.equal(reread.action, "reread");
});

test("a failed check with missing action cannot trigger an automatic retry", () => {
  const f = checking();
  checkExits(f, [1]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertStopped(implementAt(f), "check-failed");
  const checks = checksOf(f);
  delete checks[0].action;
  rewriteLaunch(f, (stored) => ({ ...stored, checks }));
  const before = launchFile(f);
  assertStopped(runLaunch(f), "not-prepared");
  assert.equal(launchFile(f), before);
});

for (const [path, edit, original] of [
  ["package.json", "echo '{}' > package.json", MANIFEST],
  ["package-lock.json", "rm package-lock.json", "{}\n"],
]) {
  test(`when reread disables checks via ${path}, run keeps the implement failure until checks are restored`, () => {
    const f = checking();
    checkExits(f, [3]);
    fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
    const failure = assertStopped(implementAt(f), "check-failed");
    const checks = checksOf(f);
    agreedAfterChange(() => f);
    fakeRereader(f, `${edit}\n${REREAD_REPLY}`);
    const stopped = assertStopped(runLaunch(f), "check-failed");
    assert.deepEqual(actionsOf(stopped), ["reread"]);
    assert.equal(headOf(f), baseOf(f));
    assert.equal(stopped.detail, failure.detail);
    assert.deepEqual(checksOf(f), checks);
    assertWaiting(f, failure.detail);
    writeFileSync(join(worktreeOf(f), path), original);
    retryAndReview(f);
  });
}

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
  assert.equal(implementAt(f).status, 0);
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
    assessments: { ...ASSESSMENTS, tests: gap },
    documents: [],
    handoff: [followUp],
  };
  fakeReviewer(f, {
    self: CLEAN.self,
    independent: { reply: { ...CLEAN.independent.reply, structured_output } },
  });
  assert.equal(review(f).status, 0);
  assertReviewEvidence(f, true);
  publicationReply(f, () => publication);
  const text = bodyText(f);
  const [prompt] = logLines(f, "body-inputs");
  assert.ok(prompt.includes(success));
  assert.ok(prompt.includes(gap));
  assert.doesNotMatch(prompt, /private-check/);
  const [before, remaining] = text.split("## Remaining work and owners");
  const verified = before
    .split("## Verification and unverified items")[1]
    .split("## Documents and sources")[0];
  assert.ok(verified.includes(success));
  assert.ok(verified.includes(gap));
  assert.ok(remaining.includes(followUp));
  assert.doesNotMatch(remaining, /check:feedback/);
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
    };
    if (change)
      rewriteLaunch(f, (stored) => ({
        ...stored,
        checks: [passed, { ...passed, ...change }],
      }));
    fakeReviewer(f, CLEAN);
    assert.equal(review(f).status, 0);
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
  assert.equal(implementAt(f).status, 0);
  fakeReviewer(f, REJECTED);
  assert.equal(review(f).status, 0);
  const prior = checksOf(f);
  fakeRepairer(f, EDIT_FILE + REPAIR_REPLY);
  assert.equal(repair(f).status, 0);
  rewriteLaunch(f, (stored) => ({ ...stored, checks: prior }));
  fakeReviewer(f, BOTH_OPEN);
  assert.equal(review(f).status, 0);
  assertReviewEvidence(f, false);
});

test("a repair amends the one commit on the base, and a later turn on the same tree does not run the passed check again", () => {
  const f = checking();
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assert.equal(implementAt(f).status, 0);
  const implementedCommit = headOf(f);
  fakeReviewer(f, REJECTED);
  assert.equal(review(f).status, 0);

  fakeRepairer(f, EDIT_FILE + REPAIR_REPLY);
  assert.equal(repair(f).status, 0);
  assertOneCommitOnBase(f);
  assert.notEqual(headOf(f), implementedCommit);
  assert.deepEqual(
    git(worktreeOf(f), "diff", "--name-only", baseOf(f), "HEAD").split("\n"),
    ["CHANGE.md", "README.md"],
  );
  assert.equal(checkCalls(f).length, 2);

  fakeReviewer(f, BOTH_OPEN);
  assert.equal(review(f).status, 0);
  assertReviewEvidence(f, true);
  const repairedCommit = headOf(f);
  fakeRepairer(f, REPAIR_REPLY);
  assert.equal(repair(f).status, 0);
  assert.equal(checkCalls(f).length, 2);
  assert.equal(checksOf(f).length, 2);
  assert.equal(headOf(f), repairedCommit);
});

test("a passed check with a nonzero exit code cannot skip verification on the same tree", () => {
  const f = checking();
  checkExits(f, [0, 2]);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assert.equal(implementAt(f).status, 0);
  fakeReviewer(f, REJECTED);
  assert.equal(review(f).status, 0);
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

for (const lock of ["untracked", "staged", "committed"]) {
  test(`reread removing the only ${lock} lockfile change preserves the failed check across resumes`, () => {
    const f = fixture();
    const committed = lock === "committed";
    const command = committed
      ? "grep -q broken package-lock.json && exit 3\nexit 0"
      : "exit 3";
    commitToBase(f, {
      "package.json": JSON.stringify({
        scripts: { "check:feedback": committed ? "echo checked" : "exit 3" },
      }),
    });
    writeFileSync(join(f.bin, "npm"), `#!/bin/sh\n${command}\n`, {
      mode: 0o755,
    });
    assert.equal(prepare(f).status, 0);
    const stage = lock === "staged" ? "git add package-lock.json\n" : "";
    fakeClaude(f, "echo '{}' > package-lock.json\n" + stage + SESSION_REPLY);
    if (committed) {
      assert.equal(implementAt(f).status, 0);
      fakeReviewer(f, REJECTED);
      assert.equal(review(f).status, 0);
      fakeRepairer(f, "echo broken > package-lock.json\n" + REPAIR_REPLY);
    }
    const failed = assertStopped(
      committed ? repair(f) : implementAt(f),
      "check-failed",
    );
    agreedAfterChange(() => f);
    fakeRereader(f, "rm package-lock.json\n" + REREAD_REPLY);
    const first = assertStopped(runLaunch(f), "check-failed");
    assert.equal(first.detail, failed.detail);
    assert.deepEqual(
      (first.steps as Record<string, unknown>[]).map((step) => step.action),
      ["reread"],
    );
    const again = assertStopped(runLaunch(f), "check-failed");
    assert.equal(again.detail, failed.detail);
    assert.deepEqual(again.steps, []);
  });
}
