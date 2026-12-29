import {
  prepareResume,
  review,
  fakeReviewer,
  CLEAN,
  git,
  verifiedWork,
  reused,
  planCapture,
  withMedia,
  publishable,
  CONTINUE_REPLY,
  type Fixture,
  IMPLEMENTED,
  PNG,
  REJECTED,
  type Turn,
  WRITE_PNG,
  allStates,
  assertStopped,
  captureAt,
  capturing,
  continueWork,
  fakeCapture,
  fakeContinuer,
  fakeRounds,
  fixture,
  judging,
  launchRecord,
  assertSucceeded,
  outputOf,
  commitChange,
  prepare,
  prepared,
  recordedBase,
  rewriteLaunch,
  run,
  runLaunch,
  signalWhileCommandWaits,
  shaped,
  worktreeOf,
  assertIncludesAll,
  useLaunchFixture,
  CLEAN_REVIEWS,
  type RunOut,
  ranOk,
  actionsOf,
} from "../fixtures/_launch-fixture.ts";
import assert from "node:assert/strict";
import {
  unlinkSync,
  existsSync,
  renameSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { panelContext } from "../../scripts/review/decisions.ts";
import { captureStateOf } from "../../scripts/capture/capture.ts";
import { preparedAt } from "../../scripts/launch-state.ts";
import { inspect } from "../../scripts/actions.ts";

useLaunchFixture();

const assertCapturePrompt = (
  stdin: string,
  base: string,
  how: string,
  logTail: string,
): void => {
  assertIncludesAll(stdin, [
    "#42",
    "owner/repo",
    how,
    `CAPTURE_OUTPUT_BEGIN\n${logTail}\nCAPTURE_OUTPUT_END`,
    "coordinating agent",
    `git diff ${base}`,
    "Do not commit. After your turn ends, launch.ts runs",
  ]);
  assert.ok(!stdin.includes(".dotagents.json"), stdin);
};

const reported = (capture_required: boolean) => ({
  session_id: "s-1",
  result: "done",
  structured_output: {
    outside: capture_required
      ? "Changed the checkout interaction"
      : "Internal refactor",
    cannot_reach: "none",
    better_approach: "none",
    capture_required,
  },
});

const SCREEN_IMPLEMENTED: Turn = { ...IMPLEMENTED, screen: true };

const ALWAYS_FAIL = "echo failing\nexit 1\n";

function capturedFixture(body: string, planned = true): Fixture {
  const f = prepared({ check: "true" });
  writeFileSync(join(f.logs, "shot.png"), PNG);
  if (planned) planCapture(f);
  fakeCapture(f, body);
  return f;
}

test("both reviews follow the planned capture on the implemented tree", () => {
  const f = capturedFixture(WRITE_PNG);
  fakeRounds(f, { implement: [SCREEN_IMPLEMENTED], ...CLEAN_REVIEWS });
  const out = ranOk(f);
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(summary.verified, {
    self: "self-1 checked",
    independent: "ind-1 checked",
  });
  assert.deepEqual(actionsOf(out), ["implement", "capture", "review"]);
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(out.steps[1], {
    action: "capture",
    ok: true,
    decision: "execute",
    n: 1,
  });
});

test("an internal TSX refactor ignores a leftover capture script", () => {
  const f = capturedFixture(ALWAYS_FAIL, false);
  writeFileSync(
    join(preparedAt(worktreeOf(f))!.gate.dir, "capture.ts"),
    "export default () => {}",
  );
  fakeRounds(f, {
    implement: [{ ...SCREEN_IMPLEMENTED, reply: reported(false) }],
    ...CLEAN_REVIEWS,
  });
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), ["implement", "review"]);
  assert.equal(out.verdict, "accepted");
});

test("a failed capture without a current requirement cannot trigger retry or recovery", () => {
  const f = capturing(ALWAYS_FAIL);
  assertStopped(captureAt(f), "capture-failed");
  rewriteLaunch(f, ({ capture_required: _, ...stored }) => stored);
  const root = worktreeOf(f);
  const before = launchRecord(root);
  assert.equal(assertSucceeded(captureAt(f)).decision, "not_required");
  assertStopped(continueWork(f), "nothing-to-continue");
  assert.deepEqual(launchRecord(root), before);
});

test("a repair can require the first capture before reviewers see the fix", () => {
  const f = capturedFixture(WRITE_PNG, false);
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    self: [REJECTED.self as Turn],
    independent: [REJECTED.independent as Turn],
    repair: [{ change: true, reply: reported(true) }],
  });
  assertStopped(runLaunch(f), "capture-unavailable", "resume");
  assert.equal(launchRecord(worktreeOf(f)).capture_required, true);
});

test("after a repair that changes a screen file, run captures again before the next review", () => {
  const f = capturedFixture(WRITE_PNG);
  fakeRounds(f, {
    implement: [SCREEN_IMPLEMENTED],
    self: [
      REJECTED.self as Turn,
      { reply: judging("self-2", allStates("fixed")) },
    ],
    independent: [
      REJECTED.independent as Turn,
      { reply: judging("ind-2", allStates("fixed")) },
    ],
    repair: [
      {
        screen: true,
        change: true,
        reply: {
          session_id: "s-1",
          result: "repaired",
          total_cost_usd: 0.25,
          duration_ms: 900,
        },
      },
    ],
  });
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), [
    "implement",
    "capture",
    "review",
    "repair",
    "capture",
    "review",
  ]);
  assert.equal(out.verdict, "accepted");
});

test("capture failure stops for diagnosis and retry captures before review without restarting implementation", () => {
  const f = prepareResume();
  writeFileSync(join(f.logs, "shot.png"), PNG);
  planCapture(f);
  fakeCapture(f, ALWAYS_FAIL);
  fakeRounds(f, { implement: [SCREEN_IMPLEMENTED], ...CLEAN_REVIEWS });
  const worktree = worktreeOf(f);
  for (const actions of [["implement", "capture"], ["capture"]]) {
    const out = assertStopped(
      run(f, ["resume", worktree]),
      "capture-failed",
    ) as RunOut;
    assert.deepEqual(actionsOf(out), actions);
    assert.deepEqual(out.next, {
      action: "retry",
      condition: "capture-retry",
      args: ["resume", worktree],
    });
    assert.equal(out.detail, "The capture command exited 1.");
    const { last_capture } = out.summary as Record<string, unknown>;
    assert.match(
      String((last_capture as Record<string, unknown>).log_tail),
      /failing/,
    );
    assert.equal(launchRecord(worktree).continues, undefined);
    assert.equal(launchRecord(worktree).reviews, undefined);
  }
  fakeCapture(f, WRITE_PNG);
  assert.deepEqual(actionsOf(ranOk(f)), ["capture", "review"]);
});

for (const [reason, body] of [
  ["capture-unavailable", "exit 78\n"],
  ["invalid-capture", "exit 0\n"],
]) {
  test(`when the capture stops with ${reason}, run stops with ${reason} and its last step is the capture`, () => {
    const f = capturedFixture(body);
    fakeRounds(f, { implement: [SCREEN_IMPLEMENTED], ...CLEAN_REVIEWS });
    const out = assertStopped(runLaunch(f), reason) as RunOut;
    assert.deepEqual(actionsOf(out), ["implement", "capture"]);
    assert.equal(out.steps[1].reason, reason);
  });
}

test("explicit recovery sends the current capture failure to the implementation session", () => {
  const f = verifiedWork(undefined, true);
  planCapture(f);
  fakeCapture(f, "echo out-1\necho out-2\nexit 1\n");
  assertStopped(captureAt(f), "capture-failed");
  fakeRounds(f, {
    continue: [{ reply: { session_id: "s-1", result: "done" } }],
  });
  const worktree = worktreeOf(f);
  assertSucceeded(run(f, ["resume", worktree, "--recover", "continue"]));
  assertCapturePrompt(
    readFileSync(join(f.logs, "continue-0-stdin"), "utf8"),
    recordedBase(f),
    "with exit code 1",
    "out-1\nout-2",
  );
  assert.equal((launchRecord(worktree).continues as unknown[]).length, 1);
});

const failedCapture = reused(() => {
  const f = capturing(ALWAYS_FAIL);
  assertStopped(captureAt(f), "capture-failed");
  return f;
});

function assertRecapture(f: Fixture) {
  fakeContinuer(f, CONTINUE_REPLY);
  assertStopped(continueWork(f), "nothing-to-continue");
  assert.ok(!existsSync(join(f.logs, "continue-calls")));
  fakeCapture(f, WRITE_PNG);
  fakeRounds(f, CLEAN_REVIEWS);
  assert.deepEqual(actionsOf(ranOk(f)), ["capture", "review"]);
}

test("a changed script invalidates the previous capture failure", () => {
  const f = failedCapture();
  planCapture(f, "export default async () => {}");
  assertRecapture(f);
});

test("a new commit invalidates the previous capture failure", () => {
  const f = failedCapture();
  writeFileSync(join(worktreeOf(f), "README.md"), "fixed after the capture\n");
  commitChange(f);
  assertRecapture(f);
});

for (const problem of ["missing", "duplicate"]) {
  test(`a failed capture with a ${problem} number requires recapture`, () => {
    const f = failedCapture();
    rewriteLaunch(f, (stored) => {
      const [shot] = stored.captures as Record<string, unknown>[];
      const { n: _, ...rest } = shot;
      return {
        ...stored,
        captures: problem === "missing" ? [rest] : [shot, shot],
      };
    });
    assertRecapture(f);
  });
}

test("continue after a capture command that ended by a signal says the command failed without an exit code", () => {
  const f = capturing("kill -KILL $$\n");
  const failed = assertStopped(captureAt(f), "capture-failed");
  assert.deepEqual(failed.next, {
    action: "retry",
    condition: "capture-retry",
    args: ["resume", worktreeOf(f)],
  });
  assert.equal(failed.exit_code, null);
  fakeContinuer(f, CONTINUE_REPLY);
  assertSucceeded(continueWork(f));
  assertCapturePrompt(
    readFileSync(join(f.logs, "continue-stdin"), "utf8"),
    recordedBase(f),
    "without an exit code",
    "",
  );
});

test("run ended by SIGTERM during a capture exits 143 with nothing on stdout and leaves no capture command or child", async () => {
  const f = capturedFixture(
    'echo $$ >> "$LOGS/capture-pids"\nsleep 60 &\necho $! >> "$LOGS/capture-pids"\nwait\n',
  );
  fakeRounds(f, { implement: [SCREEN_IMPLEMENTED], ...CLEAN_REVIEWS });
  const result = await signalWhileCommandWaits(
    f,
    { action: "run", worktree: worktreeOf(f) },
    "capture-pids",
    2,
  );
  assert.equal(result.code, 143);
  assert.equal(result.stdout, "");
  assert.equal(result.pids.length, 2);
});

test("prepare --capture requires a harness script before review, even without screen extensions", () => {
  const f = fixture();
  const prepared = assertSucceeded(
    prepare(f, { restrictions: { capture_required: true } }),
  );
  assert.ok(String(prepared.capture_script).endsWith("/agent-gate/capture.ts"));
  fakeRounds(f, {
    implement: [{ ...IMPLEMENTED, edit: true, reply: reported(false) }],
    ...CLEAN_REVIEWS,
  });
  assertStopped(runLaunch(f), "capture-unavailable", "resume");
  assert.equal(launchRecord(worktreeOf(f)).reviews, undefined);
});

test("an unplanned screen change needs a script and damaged media require a new capture and review", () => {
  const f = capturedFixture(WRITE_PNG, false);
  fakeRounds(f, {
    implement: [
      {
        ...IMPLEMENTED,
        files: { "checkout.ts": "export const label = 'Confirm';" },
        reply: reported(true),
      },
    ],
    self: [{ reply: shaped("self-1") }, { reply: shaped("self-2") }],
    independent: [{ reply: shaped("ind-1") }, { reply: shaped("ind-2") }],
  });
  assertStopped(runLaunch(f), "capture-unavailable");
  assert.equal(launchRecord(worktreeOf(f)).capture_required, true);
  planCapture(f);
  assert.deepEqual(actionsOf(ranOk(f)), ["capture", "review"]);
  const [first] = launchRecord(worktreeOf(f)).captures as { output: string }[];
  writeFileSync(join(first.output, ".DS_Store"), "");
  assert.deepEqual(actionsOf(ranOk(f)), []);
  writeFileSync(join(first.output, "review", "list.png"), "");
  assert.deepEqual(actionsOf(ranOk(f)), ["capture", "review"]);
  assert.ok(existsSync(join(first.output, ".DS_Store")));
  assert.deepEqual(actionsOf(ranOk(f)), []);
});

function reviewedCapture(
  root: string,
  stored: Record<string, unknown>,
  original: Record<string, unknown>,
  capture: unknown,
) {
  const {
    required: _,
    verdict: _verdict,
    rechecks: _rechecks,
    ...source
  } = original;
  return {
    ...source,
    capture,
    empty_seal: panelContext(root, stored, { ...original, capture }),
  };
}

test("a duplicate capture number cannot transfer approval to a new script", () => {
  const f = withMedia();
  assertSucceeded(publishable(f));
  planCapture(f, "export default async () => {}");
  assert.equal(assertSucceeded(captureAt(f)).n, 2);
  assertStopped(publishable(f), "not-accepted");
  rewriteLaunch(f, (stored) => {
    const [first, second] = stored.captures as Record<string, unknown>[];
    return { ...stored, captures: [first, { ...second, n: first.n }] };
  });
  assertStopped(publishable(f), "invalid-capture");
  fakeRounds(f, CLEAN_REVIEWS);
  assert.deepEqual(actionsOf(ranOk(f)), ["capture", "review"]);
  assertSucceeded(publishable(f));
});

test("changing the reviewed number to match a replacement capture cannot authorize publication", () => {
  const f = withMedia();
  const { captures, reviews } = launchRecord(worktreeOf(f)) as {
    captures: Record<string, unknown>[];
    reviews: Record<string, unknown>[];
  };
  rewriteLaunch(f, (stored) => ({
    ...stored,
    captures: [{ ...captures[0], n: 2 }],
    reviews: [{ ...reviews[0], capture: 2 }],
  }));
  assertStopped(publishable(f), "review-inconsistent");
});

test("reuse accepts a direct media directory and releases attachments only after verification", () => {
  const prepared = preparedAt(worktreeOf(withMedia()))!;
  const [shot] = prepared.stored.captures as {
    tree: string;
    output: string;
    files: { sha256: string }[];
  }[];
  const read = () => captureStateOf(prepared, shot.tree, "publish");
  const dir = prepared.gate.dir;
  const output = join(dir, "media-test_1");
  renameSync(shot.output, output);
  for (const path of [
    join(dir, "other"),
    join(dir, "media-"),
    output + "/../media-test_1",
  ]) {
    shot.output = path;
    const state = read();
    assert.equal(state.decision, "execute");
    assert.equal(state.invalid, "Error: Unexpected capture directory");
  }
  shot.output = output;
  const review = captureStateOf(prepared, shot.tree);
  assert.equal(review.decision, "reused");
  assert.equal(review.attachments, undefined);
  const state = read();
  assert.equal(state.decision, "reused");
  assert.deepEqual(
    state.attachments,
    new Map([["capture-media/list.png", PNG]]),
  );
  shot.files[0].sha256 = "changed";
  const invalid = read();
  assert.equal(invalid.decision, "execute");
  assert.equal(invalid.invalid, "Error: Captured files changed.");
  assert.ok(!("attachments" in invalid));
});

test("only a positive safe capture number and zero exit code allow reuse", () => {
  const f = withMedia();
  const prepared = preparedAt(worktreeOf(f))!;
  const [shot] = prepared.stored.captures as { tree: string }[];
  const state = (n: unknown, exit_code: unknown) =>
    captureStateOf(
      {
        ...prepared,
        stored: { ...prepared.stored, captures: [{ ...shot, n, exit_code }] },
      },
      shot.tree,
    );
  assert.equal(state(1, 0).decision, "reused");
  assert.equal(state(Number.MAX_SAFE_INTEGER, 0).decision, "reused");
  for (const [n, code] of [
    [undefined, 0],
    [0, 0],
    [-1, 0],
    [1.5, 0],
    [2 ** 53, 0],
    [1, undefined],
    [1, null],
    [1, 1],
  ]) {
    const plan = state(n, code);
    assert.equal(
      plan.decision,
      "execute",
      `capture ${String(n)}, exit ${String(code)}`,
    );
    assert.equal(plan.invalid, "Error: Invalid capture number or exit code");
  }
});

test("losing the capture requirement and reviewed media blocks commit before checks", () => {
  const f = capturing(WRITE_PNG, "");
  const root = worktreeOf(f);
  const head = git(root, "rev-parse", "HEAD");
  assertSucceeded(captureAt(f));
  fakeReviewer(f, CLEAN);
  assertSucceeded(review(f));
  const prepared = preparedAt(root)!;
  assert.equal(prepared.launch.capture_required, true);
  unlinkSync(join(prepared.gate.dir, "capture.ts"));
  rewriteLaunch(
    f,
    ({ captures: _, capture_required: _required, ...stored }) => stored,
  );
  assertStopped(runLaunch(f), "not-captured");
  assert.equal(git(root, "rev-parse", "HEAD"), head);
  assert.equal(launchRecord(root).checks, undefined);
});

test("publication rejects missing capture numbers and failed exits even when the review agrees", () => {
  const f = withMedia();
  const { captures, reviews } = launchRecord(worktreeOf(f)) as {
    captures: Record<string, unknown>[];
    reviews: Record<string, unknown>[];
  };
  for (const [n, exit_code] of [
    [undefined, 0],
    [1, 1],
  ]) {
    rewriteLaunch(f, (stored) => ({
      ...stored,
      captures: [{ ...captures[0], n, exit_code }],
      reviews: [reviewedCapture(worktreeOf(f), stored, reviews[0], n)],
    }));
    const before = launchRecord(worktreeOf(f));
    assertStopped(publishable(f), "invalid-capture");
    assert.equal(inspect({ worktree: worktreeOf(f) }).ok, true);
    assert.deepEqual(launchRecord(worktreeOf(f)), before);
  }
  fakeRounds(f, CLEAN_REVIEWS);
  const resumed = ranOk(f);
  assert.deepEqual(actionsOf(resumed), ["capture", "review"]);
  assert.equal(resumed.verdict, "accepted");
  assertSucceeded(publishable(f));
});

test("recapture cannot inherit an earlier review when a capture lost its number or reached the safe integer limit", () => {
  const f = withMedia();
  const { captures, reviews } = launchRecord(worktreeOf(f)) as {
    captures: Record<string, unknown>[];
    reviews: Record<string, unknown>[];
  };
  for (const n of [undefined, Number.MAX_SAFE_INTEGER]) {
    const capture = n ?? 1;
    rewriteLaunch(f, (stored) => ({
      ...stored,
      captures: [{ ...captures[0], n, exit_code: 1 }],
      reviews: [reviewedCapture(worktreeOf(f), stored, reviews[0], capture)],
    }));
    const shot = assertSucceeded(captureAt(f));
    assert.equal(shot.decision, "execute");
    assert.ok(
      Number.isSafeInteger(shot.n) && Number(shot.n) > 0 && shot.n !== capture,
    );
    assertStopped(publishable(f), "not-accepted");
  }
});
