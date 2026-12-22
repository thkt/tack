/// <reference types="node" />
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  CLEAN,
  PNG,
  type Fixture,
  SESSION_CHANGE,
  SESSION_REPLY,
  WRITE_PNG,
  allEnded,
  assertChildEnded,
  BACKGROUND_CHILD,
  assertStopped,
  callOf,
  captureAt,
  capturing,
  commitToBase,
  fakeCapture,
  fakeClaude,
  fakeReviewer,
  fixture,
  git,
  isRunning,
  killPids,
  spawnLaunch,
  waitFor,
  agree,
  launchFile,
  signalWhileCommandWaits,
  launchRecord,
  assertSucceeded,
  commitChange,
  pidsIn,
  prepare,
  review,
  reviewOut,
  headOf,
  rewriteLaunch,
  run,
  worktreeOf,
  useLaunchFixture,
  callCount,
  logLines,
} from "./_launch-fixture.ts";
import { captureStateOf } from "../scripts/capture.ts";
import { preparedAt } from "../scripts/launch-state.ts";

useLaunchFixture();

const STOPPED_AFTER_START = [
  "action",
  "ok",
  "tree",
  "n",
  "output",
  "exit_code",
  "log_tail",
  "reason",
  "detail",
  "next",
];
const TREE_DETAIL =
  /^The working tree was ([0-9a-f]{40}) before the capture and ([0-9a-f]{40}|null) after it\. A capture does not write into the checkout\.$/;

test("a later tree that changes a screen file needs a capture", () => {
  const f = fixture();
  assertSucceeded(prepare(f));
  const worktree = worktreeOf(f);
  const decisionAfter = (path: string) => {
    writeFileSync(join(worktree, path), "x");
    git(worktree, "add", path);
    const tree = git(worktree, "write-tree");
    return captureStateOf(preparedAt(worktree)!, tree).decision;
  };
  assert.equal(decisionAfter("notes.txt"), "not_required");
  assert.equal(decisionAfter("page.css"), "execute");
  assert.equal(decisionAfter("page.css"), "execute");
});

const capturesOf = (f: Fixture): Record<string, unknown>[] =>
  (launchRecord(worktreeOf(f)).captures ?? []) as Record<string, unknown>[];

function writeChecked(
  f: Fixture,
  path: string,
  content: string | Buffer,
  mode = 0o644,
): void {
  const file = join(worktreeOf(f), path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  chmodSync(file, mode);
  commitChange(f);
}

function succeeded(
  f: Fixture,
  env: Record<string, string> = {},
): Record<string, unknown> {
  const out = assertSucceeded(captureAt(f, env));
  assert.equal(out.ok, true);
  return out;
}

const unchangedDecision = (
  f: Fixture,
  decision: string,
  n?: number,
): Record<string, unknown> => {
  const text = launchFile(f);
  const calls = callCount(f, "capture");
  const out = succeeded(f);
  assert.equal(out.decision, decision);
  if (n !== undefined) assert.equal(out.n, n);
  assert.equal(callCount(f, "capture"), calls);
  assert.equal(launchFile(f), text);
  return out;
};

const porcelainOf = (f: Fixture): string =>
  git(worktreeOf(f), "status", "--porcelain");

const reviewCallsOf = (f: Fixture) => logLines(f, "calls");

test("capture stops before starting the adapter and keeps launch.json when the session has not finished or the change is not committed", () => {
  const f = fixture();
  commitToBase(f, { "playwright.config.ts": "export default {}" });
  assert.equal(prepare(f).status, 0);
  fakeCapture(f, "exit 0\n");
  let text = launchFile(f);
  const early = assertStopped(captureAt(f), "not-implemented");
  assert.equal(
    early.detail,
    `launch.json of ${worktreeOf(f)} has no implement.session_id.`,
  );
  assert.equal(launchFile(f), text);

  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assert.equal(
    run(f, { action: "implement", worktree: worktreeOf(f) }).status,
    0,
  );
  writeFileSync(join(worktreeOf(f), "README.md"), "edited without a commit\n");
  text = launchFile(f);
  const unchecked = assertStopped(captureAt(f), "not-done");
  assert.equal(
    unchecked.detail,
    `The worktree ${worktreeOf(f)} has uncommitted changes: M README.md`,
  );
  assert.equal(launchFile(f), text);
  assert.equal(callCount(f, "capture"), 0);
});

test("a failed capture does not become the passed capture, so the same tree runs again as capture 2", () => {
  const f = capturing("exit 1\n");
  assertStopped(captureAt(f), "capture-failed");
  const out = assertStopped(captureAt(f), "capture-failed");
  assert.equal(out.n, 2);
  assert.notEqual(out.output, capturesOf(f)[0].output);
});

test("exit 1 stops with capture-failed and nine fields, and records a failed capture with both output streams", () => {
  const f = capturing("echo out-line\necho err-line >&2\nexit 1\n");
  const out = assertStopped(captureAt(f), "capture-failed");
  assert.deepEqual(Object.keys(out), STOPPED_AFTER_START);
  assert.equal(out.exit_code, 1);
  assert.equal(out.detail, "The capture command exited 1.");
  assert.ok(
    String(out.log_tail).includes("out-line") &&
      String(out.log_tail).includes("err-line"),
    String(out.log_tail),
  );
  const [record] = capturesOf(f);
  assert.equal(record.outcome, "failed");
  assert.equal(record.exit_code, 1);
  assert.equal(record.log_tail, out.log_tail);
});

test("log_tail keeps the last 80 lines and at most the last 6000 characters", () => {
  const f = capturing(
    'i=1\nwhile [ $i -le 81 ]; do echo "line$i"; i=$((i+1)); done\nexit 1\n',
  );
  const lines = assertStopped(captureAt(f), "capture-failed");
  assert.equal(
    lines.log_tail,
    Array.from({ length: 80 }, (_, index) => `line${index + 2}`).join("\n"),
  );
  fakeCapture(
    f,
    `"$NODE" -e 'process.stdout.write("b" + "a".repeat(6999) + "\\n\\n")'\nexit 1\n`,
  );
  const long = assertStopped(captureAt(f), "capture-failed");
  assert.equal(long.log_tail, "a".repeat(6000));
});

test("exit 78 stops with capture-unavailable and records unavailable, also when the adapter wrote into the worktree", () => {
  const f = capturing("exit 78\n");
  const out = assertStopped(captureAt(f), "capture-unavailable");
  assert.deepEqual(Object.keys(out), STOPPED_AFTER_START);
  assert.equal(
    out.detail,
    "The capture command reported that the capture cannot run here (exit 78).",
  );
  assert.equal(out.exit_code, 78);
  fakeCapture(f, "echo written > written.txt\nexit 78\n");
  assertStopped(captureAt(f), "capture-unavailable");
  assert.deepEqual(
    capturesOf(f).map((record) => record.outcome),
    ["unavailable", "unavailable"],
  );
});

test("an adapter that writes a file git does not ignore into the worktree stops with source-changed naming both trees, whether it exits 0 or 1", () => {
  const f = capturing("echo written > written-0.txt\nexit 0\n");
  for (const exit of [0, 1]) {
    if (exit === 1) {
      commitChange(f);
      fakeCapture(f, "echo written > written-1.txt\nexit 1\n");
    }
    const out = assertStopped(captureAt(f), "source-changed");
    assert.match((out.next as { instruction: string }).instruction, /差分/);
    const match = TREE_DETAIL.exec(String(out.detail));
    assert.ok(match, String(out.detail));
    assert.equal(match[1], out.tree);
    assert.notEqual(match[2], match[1]);
    assert.equal(out.exit_code, exit);
    assert.equal(capturesOf(f).at(-1)?.outcome, "source_changed");
  }
});

test(
  "a capture past the time limit stops with capture-timeout and leaves no adapter or child, also when it wrote into the worktree or its child ignores SIGTERM",
  { timeout: 60_000 },
  async () => {
    const waiting =
      'echo $$ >> "$LOGS/capture-pids"\nsleep 60 &\necho $! >> "$LOGS/capture-pids"\nwait\n';
    const f = capturing(waiting);
    const env = { LAUNCH_CAPTURE_TIMEOUT_MS: "2000" };
    const bodies = [
      waiting,
      `echo written > written.txt\n${waiting}`,
      `sh -c 'trap "" TERM; echo $$ >> "$LOGS/capture-pids"; sleep 60 & echo $! >> "$LOGS/capture-pids"; wait' &\n${waiting}`,
    ];
    for (const [index, body] of bodies.entries()) {
      if (index === 2) commitChange(f);
      writeFileSync(join(f.logs, "capture-pids"), "");
      fakeCapture(f, body);
      const started = Date.now();
      const out = assertStopped(captureAt(f, env), "capture-timeout");
      assert.ok(
        Date.now() - started < 20_000,
        `capture ${index + 1} took ${Date.now() - started} ms`,
      );
      assert.deepEqual(Object.keys(out), STOPPED_AFTER_START);
      assert.equal(out.exit_code, null);
      assert.equal(
        out.detail,
        `The capture did not end within ${env.LAUNCH_CAPTURE_TIMEOUT_MS} ms.`,
      );
      assert.equal(capturesOf(f).at(-1)?.outcome, "timed_out");
      assert.equal(capturesOf(f).at(-1)?.exit_code, null);
      const pids = pidsIn(f, "capture-pids");
      assert.equal(
        pids.length,
        index === 2 ? 4 : 2,
        `capture ${index + 1} started its processes`,
      );
      assert.ok(
        await allEnded(pids),
        `still running: ${pids.filter(isRunning).join(" ")}`,
      );
    }
  },
);

test("LAUNCH_CAPTURE_TIMEOUT_MS that is not a positive integer up to 2147483647 falls back to 570000 ms", () => {
  const f = capturing(`sleep 0.3\n${WRITE_PNG}`);
  for (const value of ["0", "abc", "1.5", "2147483648"]) {
    rewriteLaunch(f, (stored) => ({ ...stored, captures: [] }));
    assert.equal(
      succeeded(f, { LAUNCH_CAPTURE_TIMEOUT_MS: value }).decision,
      "execute",
      value,
    );
  }
});

test("launch.ts ended by SIGTERM during a capture exits 143 with nothing on stdout, ends the adapter and its child, and keeps captures", async () => {
  const f = capturing(
    'trap "" TERM\necho $$ >> "$LOGS/capture-pids"\nsleep 60 &\necho $! >> "$LOGS/capture-pids"\nwait\n',
  );
  const text = launchFile(f);
  const result = await signalWhileCommandWaits(
    f,
    { action: "capture", worktree: worktreeOf(f) },
    "capture-pids",
    2,
  );
  assert.equal(result.code, 143);
  assert.equal(result.stdout, "");
  assert.deepEqual(
    result.survivors,
    [],
    `still running: ${result.survivors.join(" ")}`,
  );
  assert.equal(launchFile(f), text);
});

test("--capture without agreement prints the usage on stderr, nothing on stdout, and exits 2", () => {
  const f = capturing();
  const result = run(f, ["resume", worktreeOf(f), "--capture"]);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^usage: /);
  assert.equal(callCount(f, "capture"), 0);
});

test("media whose first bytes do not match the extension stop with invalid-capture naming the file", () => {
  const f = capturing('echo "not a png file" > "$last/list.png"\nexit 0\n');
  const out = assertStopped(captureAt(f), "invalid-capture");
  assert.ok(String(out.detail).includes("list.png"), String(out.detail));
  assert.equal(capturesOf(f).at(-1)?.outcome, "invalid_media");
});

function assertBothPrompts(
  f: Fixture,
  check: (stdin: string, name: string) => void,
): void {
  for (const name of ["self", "independent"])
    check(callOf(f, name).stdin, name);
}

test("a harness script captures a TypeScript-only change outside the target without Playwright, a spec or a media commit", () => {
  const f = capturing(WRITE_PNG, "echo view > view.ts\n");
  const gate = git(
    worktreeOf(f),
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "agent-gate",
  );
  writeFileSync(join(gate, "capture.ts"), "export default () => {}");
  const head = headOf(f);
  const result = succeeded(f);
  assert.equal(result.decision, "execute");
  assert.equal(dirname(String(result.output)), gate);
  assert.deepEqual(readFileSync(join(String(result.output), "list.png")), PNG);
  assert.equal(headOf(f), head);
  assert.equal(porcelainOf(f), "");
  assert.ok(!existsSync(join(worktreeOf(f), "capture-media")));
  unchangedDecision(f, "reused", 1);
  writeChecked(f, "view.ts", "another view");
  assert.equal(succeeded(f).n, 2);
  writeFileSync(join(gate, "capture.ts"), "export default async () => {}");
  assert.equal(succeeded(f).n, 3);
});

test("a fresh capture is required before review and both reviews receive the same external paths", () => {
  const f = capturing();
  fakeReviewer(f, CLEAN);
  assertStopped(review(f), "not-captured");
  assert.deepEqual(reviewCallsOf(f), []);
  const { output } = succeeded(f);
  assert.equal(reviewOut(f).ok, true);
  assertBothPrompts(f, (text) =>
    assert.ok(text.includes(join(String(output), "list.png"))),
  );
  writeChecked(f, "view.ts", "changed");
  assertStopped(review(f), "not-captured");
});

test("empty output and symbolic links cannot provide review media", () => {
  for (const command of ["exit 0", 'ln -s "$LOGS/shot.png" "$last/list.png"']) {
    const f = capturing(command);
    assertStopped(captureAt(f), "invalid-capture");
    assertStopped(review(f), "not-captured");
  }
});

test("the tack adapter reports unavailable when Chromium is not installed", () => {
  const f = capturing();
  const out = assertStopped(
    captureAt(f, {
      LAUNCH_CAPTURE_ADAPTER: "",
      PLAYWRIGHT_BROWSERS_PATH: join(f.logs, "empty"),
    }),
    "capture-unavailable",
  );
  assert.equal(out.exit_code, 78);
  assert.match(String(out.log_tail), /chromium/i);
});

test("a successful capture ends background children even when they closed both output streams", async () => {
  const f = capturing(`${BACKGROUND_CHILD}\n${WRITE_PNG}`);
  const result = succeeded(f);
  await assertChildEnded(f);
  assert.equal(result.decision, "execute");
});

test("after SIGKILL of launch alone a surviving capture blocks another writer until its group exits", async () => {
  const f = capturing('echo $$ > "$LOGS/background"\nexec sleep 30\n');
  const waiting = spawnLaunch(f, {
    action: "capture",
    worktree: worktreeOf(f),
  });
  const before = launchFile(f);
  try {
    assert.ok(await waitFor(() => pidsIn(f, "background").length === 1, 10000));
    waiting.child.kill("SIGKILL");
    await waiting.closed;
    assert.match(
      String(assertStopped(agree(f), "child-left-running").detail),
      /capture, check or proof/,
    );
    assert.equal(launchFile(f), before);
  } finally {
    waiting.child.kill("SIGKILL");
    killPids(pidsIn(f, "background"));
  }
  assert.ok(await allEnded(pidsIn(f, "background")));
  assert.equal(agree(f).status, 0);
});
