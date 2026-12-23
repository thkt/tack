/// <reference types="node" />
import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { panelContext } from "../scripts/decisions.ts";
import { inspect } from "../scripts/turns.ts";
import { treeHash } from "../../_lib/gate_record.ts";
import {
  planCapture,
  withMedia,
  publishable,
  CONTINUE_REPLY,
  type Fixture,
  IMPLEMENTED,
  PNG,
  REJECTED,
  type Script,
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
} from "./_launch-fixture.ts";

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

const SCREEN_IMPLEMENTED: Turn = { ...IMPLEMENTED, screen: true };

const CONTINUED: Turn = {
  edit: true,
  change: true,
  reply: {
    session_id: "s-1",
    result: "continued",
    total_cost_usd: 0.4,
    duration_ms: 800,
  },
};

const UNCHANGED: Turn = {
  reply: {
    session_id: "s-1",
    result: "nothing to change",
    total_cost_usd: 0.25,
    duration_ms: 900,
  },
};

const FAIL_ONCE = `if [ ! -e "$LOGS/failed-once" ]; then\n  : > "$LOGS/failed-once"\n  echo first-line\n  echo second-line\n  exit 1\nfi\n${WRITE_PNG}`;

const ALWAYS_FAIL = "echo failing\nexit 1\n";

const continuesOf = (f: Fixture): Record<string, unknown>[] =>
  launchRecord(worktreeOf(f)).continues as Record<string, unknown>[];

function capturedFixture(body: string, planned = true): Fixture {
  const f = prepared({ check: "true" });
  writeFileSync(join(f.logs, "shot.png"), PNG);
  if (planned) planCapture(f);
  fakeCapture(f, body);
  return f;
}

function recordingRounds(f: Fixture, script: Script): void {
  fakeRounds(f, script);
  const rounds = join(f.bin, "claude-rounds");
  renameSync(join(f.bin, "claude"), rounds);
  writeFileSync(
    join(f.bin, "claude"),
    `#!/bin/sh\ncat > "$LOGS/prompt-$TACK_LAUNCH_ROLE-$$"\nexec '${rounds}' "$@" < "$LOGS/prompt-$TACK_LAUNCH_ROLE-$$"\n`,
    { mode: 0o755 },
  );
}

const continuePromptsOf = (f: Fixture): string[] =>
  readdirSync(f.logs)
    .filter((name) => name.startsWith("prompt-continue-"))
    .map((name) => readFileSync(join(f.logs, name), "utf8"));

test("with a screen change, run implements, captures, and reviews in that order, completes accepted, and the capture step has action, ok, decision, and n", () => {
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

test("without a capture plan, run has no capture step", () => {
  const f = capturedFixture(WRITE_PNG, false);
  fakeRounds(f, {
    implement: [{ ...IMPLEMENTED, edit: true }],
    ...CLEAN_REVIEWS,
  });
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), ["implement", "review"]);
  assert.equal(out.verdict, "accepted");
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

test("when a capture fails and the resumed session fixes it, run continues with the capture prompt, captures again, and reviews", () => {
  const f = capturedFixture(FAIL_ONCE);
  recordingRounds(f, {
    implement: [SCREEN_IMPLEMENTED],
    continue: [CONTINUED],
    ...CLEAN_REVIEWS,
  });
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), [
    "implement",
    "capture",
    "continue",
    "capture",
    "review",
  ]);
  assert.deepEqual(out.steps[1], {
    action: "capture",
    ok: false,
    n: 1,
    reason: "capture-failed",
  });
  assert.ok(
    !Object.hasOwn(out.steps[2], "capture"),
    JSON.stringify(out.steps[2]),
  );
  const prompts = continuePromptsOf(f);
  assert.equal(prompts.length, 1);
  assertCapturePrompt(
    prompts[0],
    recordedBase(f),
    "with exit code 1",
    "first-line\nsecond-line",
  );
  assert.deepEqual(
    continuesOf(f).map((entry) => entry.capture),
    [1],
  );
});

test("a failed capture without further edits stops again without steps, then a manual capture resumes at review", () => {
  const f = capturedFixture(ALWAYS_FAIL);
  fakeRounds(f, {
    implement: [SCREEN_IMPLEMENTED],
    continue: [UNCHANGED],
    ...CLEAN_REVIEWS,
  });
  const out = assertStopped(runLaunch(f), "capture-failed");
  const detail = `Capture 1 failed on the working tree ${treeHash(worktreeOf(f))}, and the implementing session changed nothing after it. See last_capture.log_tail in the summary.`;
  assert.deepEqual((out.next as { args: string[] }).args, [
    "resume",
    worktreeOf(f),
    "--recover",
    "capture",
  ]);
  assert.equal(out.detail, detail);
  assert.deepEqual(actionsOf(out as RunOut), [
    "implement",
    "capture",
    "continue",
  ]);
  const again = assertStopped(runLaunch(f), "capture-failed");
  assert.equal(again.detail, detail);
  const { last_capture } = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.match(
    String((last_capture as Record<string, unknown>).log_tail),
    /failing/,
  );
  assert.deepEqual(again.steps, []);
  fakeCapture(f, WRITE_PNG);
  assert.equal(outputOf(captureAt(f)).ok, true);
  const resumed = ranOk(f);
  assert.deepEqual(actionsOf(resumed), ["review"]);
  assert.equal(resumed.verdict, "accepted");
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

test("continue on a done worktree whose last capture failed on the current tree resumes with the capture prompt and prints the capture number", () => {
  const f = capturing("echo out-1\necho out-2\nexit 1\n");
  assertStopped(captureAt(f), "capture-failed");
  fakeContinuer(f, CONTINUE_REPLY);
  const out = assertSucceeded(continueWork(f));
  assert.deepEqual(Object.keys(out), [
    "action",
    "ok",
    "round",
    "session_id",
    "tree",
    "changed",
    "capture",
    "result",
    "cost_usd",
    "duration_ms",
  ]);
  assert.equal(out.capture, 1);
  assertCapturePrompt(
    readFileSync(join(f.logs, "continue-stdin"), "utf8"),
    recordedBase(f),
    "with exit code 1",
    "out-1\nout-2",
  );
  assert.deepEqual(Object.keys(continuesOf(f)[0]), [
    "round",
    "session_id",
    "tree",
    "changed",
    "capture",
    "done",
    "reply",
    "at",
  ]);
});

test("continue on a worktree changed and committed after a failed capture stops with nothing-to-continue and starts no claude", () => {
  const f = capturing(ALWAYS_FAIL);
  assertStopped(captureAt(f), "capture-failed");
  writeFileSync(join(worktreeOf(f), "README.md"), "fixed after the capture\n");
  commitChange(f);
  fakeContinuer(f, CONTINUE_REPLY);
  assertStopped(continueWork(f), "nothing-to-continue");
  assert.ok(!existsSync(join(f.logs, "continue-calls")));
});

test("a failed capture without n is not an unrepaired failed capture, so continue stops with nothing-to-continue and run calls capture", () => {
  const f = capturing(ALWAYS_FAIL);
  assertStopped(captureAt(f), "capture-failed");
  rewriteLaunch(f, (stored) => {
    const captures = stored.captures as Record<string, unknown>[];
    const { n: _, ...rest } = captures.at(-1)!;
    return { ...stored, captures: captures.with(-1, rest) };
  });
  fakeContinuer(f, CONTINUE_REPLY);
  assertStopped(continueWork(f), "nothing-to-continue");
  assert.ok(!existsSync(join(f.logs, "continue-calls")));
  fakeCapture(f, WRITE_PNG);
  fakeRounds(f, CLEAN_REVIEWS);
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), ["capture", "review"]);
});

test("continue after a capture command that ended by a signal says the command failed without an exit code", () => {
  const f = capturing("kill -KILL $$\n");
  const failed = assertStopped(captureAt(f), "capture-failed");
  assert.equal(failed.exit_code, null);
  fakeContinuer(f, CONTINUE_REPLY);
  assert.equal(continueWork(f).status, 0);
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
  assert.deepEqual(
    result.survivors,
    [],
    `still running: ${result.survivors.join(" ")}`,
  );
});

test("prepare --capture requires a harness script before review, even without screen extensions", () => {
  const f = fixture();
  const prepared = outputOf(
    prepare(f, { restrictions: { capture_required: true } }),
  );
  assert.equal(prepared.ok, true);
  assert.ok(String(prepared.capture_script).endsWith("/agent-gate/capture.ts"));
  fakeRounds(f, {
    implement: [{ ...IMPLEMENTED, edit: true }],
    ...CLEAN_REVIEWS,
  });
  assertStopped(runLaunch(f), "capture-unavailable", "resume");
  assert.equal(launchRecord(worktreeOf(f)).reviews, undefined);
});

test("an unplanned screen change needs a script and damaged media require a new capture and review", () => {
  const f = capturedFixture(WRITE_PNG, false);
  fakeRounds(f, {
    implement: [SCREEN_IMPLEMENTED],
    self: [{ reply: shaped("self-1") }, { reply: shaped("self-2") }],
    independent: [{ reply: shaped("ind-1") }, { reply: shaped("ind-2") }],
  });
  assertStopped(runLaunch(f), "capture-unavailable");
  planCapture(f);
  assert.deepEqual(actionsOf(ranOk(f)), ["capture", "review"]);
  const [first] = launchRecord(worktreeOf(f)).captures as { output: string }[];
  writeFileSync(join(first.output, ".DS_Store"), "");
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
  const review = { ...original, capture };
  return { ...review, empty_seal: panelContext(root, stored, review) };
}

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

test("publication requires a positive safe capture number and a zero exit code even when the review agrees", () => {
  const f = withMedia();
  const { captures, reviews } = launchRecord(worktreeOf(f)) as {
    captures: Record<string, unknown>[];
    reviews: Record<string, unknown>[];
  };
  for (const [n, exit_code] of [
    [undefined, 0],
    [0, 0],
    [-1, 0],
    [1.5, 0],
    [2 ** 53, 0],
    [1, undefined],
    [1, null],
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
  assert.equal(publishable(f).status, 0);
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
    const shot = outputOf(captureAt(f));
    assert.equal(shot.decision, "execute");
    assert.ok(
      Number.isSafeInteger(shot.n) && Number(shot.n) > 0 && shot.n !== capture,
    );
    assertStopped(publishable(f), "not-accepted");
  }
});
