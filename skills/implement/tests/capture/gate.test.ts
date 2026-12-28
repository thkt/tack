import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  CLEAN,
  WRITE_SCREEN,
  captureReady,
  PNG,
  type Fixture,
  SESSION_CHANGE,
  SESSION_REPLY,
  WRITE_PNG,
  reportMedia,
  assertAllEnded,
  assertChildEnded,
  BACKGROUND_CHILD,
  assertStopped,
  callOf,
  flagValue,
  captureAt,
  capturing,
  commitToBase,
  fakeCapture,
  fakeClaude,
  fakeReviewer,
  fixture,
  git,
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
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

function assertCaptureStop(f: Fixture, out: Record<string, unknown>) {
  assert.equal(out.action, "capture");
  const record = capturesOf(f).at(-1)!;
  assert.equal(typeof out.tree, "string");
  for (const field of ["tree", "n", "output", "exit_code", "log_tail"])
    assert.equal(out[field], record[field], field);
  assert.ok(Number.isSafeInteger(out.n) && Number(out.n) > 0);
  assert.ok(typeof out.output === "string" && existsSync(out.output));
  assert.equal(typeof out.log_tail, "string");
}

const TREE_DETAIL =
  /^The working tree was ([0-9a-f]{40}) before the capture and ([0-9a-f]{40}|null) after it\. A capture does not write into the checkout\.$/;

const capturesOf = (f: Fixture): Record<string, unknown>[] =>
  (launchRecord(worktreeOf(f)).captures ?? []) as Record<string, unknown>[];

function changeView(f: Fixture) {
  writeFileSync(join(worktreeOf(f), "view.ts"), "another view");
  commitChange(f);
}

function succeeded(
  f: Fixture,
  env: Record<string, string> = {},
): Record<string, unknown> {
  return assertSucceeded(captureAt(f, env));
}

test("capture stops before starting the adapter and keeps launch.json when the session has not finished or the change is not committed", () => {
  const f = fixture();
  commitToBase(f, { "playwright.config.ts": "export default {}" });
  assertSucceeded(prepare(f));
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

test("a failed capture records both streams and retries in a fresh directory", () => {
  const f = capturing("echo out-line\necho err-line >&2\nexit 1\n");
  const out = assertStopped(captureAt(f), "capture-failed");
  assertCaptureStop(f, out);
  assert.equal(out.exit_code, 1);
  assert.equal(out.detail, "The capture command exited 1.");
  assert.ok(
    String(out.log_tail).includes("out-line") &&
      String(out.log_tail).includes("err-line"),
    String(out.log_tail),
  );
  const [record] = capturesOf(f);
  assert.equal(record.outcome, "failed");
  assert.equal(out.n, 1);
  const retry = assertStopped(captureAt(f), "capture-failed");
  assert.equal(retry.n, 2);
  assert.notEqual(retry.output, out.output);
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
  assertCaptureStop(f, out);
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
    assert.match(
      (out.next as { condition: string }).condition,
      /^capture-diff$/,
    );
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
      assertCaptureStop(f, out);
      assert.equal(out.exit_code, null);
      assert.equal(
        out.detail,
        `The capture did not end within ${env.LAUNCH_CAPTURE_TIMEOUT_MS} ms.`,
      );
      assert.equal(capturesOf(f).at(-1)?.outcome, "timed_out");
      const pids = pidsIn(f, "capture-pids");
      assert.equal(
        pids.length,
        index === 2 ? 4 : 2,
        `capture ${index + 1} started its processes`,
      );
      await assertAllEnded(() => pids);
    }
  },
);

test("invalid timeout overrides do not prematurely terminate a capture", () => {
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

test("a script changed during capture cannot provide review evidence", () => {
  const f = capturing(`echo changed >> "$1"\n${WRITE_PNG}`);
  const out = assertStopped(captureAt(f), "source-changed");
  assert.equal(out.detail, "Capture script changed during capture.");
  assert.equal(capturesOf(f)[0].outcome, "source_changed");
  assertStopped(review(f), "not-captured");
});

test("a harness script captures a TypeScript-only change outside the target without Playwright, a spec or a media commit", () => {
  const f = capturing(
    `echo '\x1e["debug.log"]'\n${WRITE_PNG}`,
    "echo view > view.ts\n",
  );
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
  assert.equal(
    logLines(f, "capture-args").at(-1),
    join(String(result.output), "review"),
  );
  assert.deepEqual(
    readFileSync(join(String(result.output), "review", "list.png")),
    PNG,
  );
  assert.equal(headOf(f), head);
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "");
  assert.ok(!existsSync(join(worktreeOf(f), "capture-media")));
  const before = launchFile(f);
  const reused = succeeded(f);
  assert.equal(reused.decision, "reused");
  assert.equal(reused.n, 1);
  assert.equal(callCount(f, "capture"), 1);
  assert.equal(launchFile(f), before);
  changeView(f);
  assert.equal(succeeded(f).n, 2);
  writeFileSync(join(gate, "capture.ts"), "export default async () => {}");
  assert.equal(succeeded(f).n, 3);
});

test("a fresh capture is required before review and both reviews receive the same external paths", () => {
  const f = capturing();
  fakeReviewer(f, CLEAN);
  assertStopped(review(f), "not-captured");
  assert.deepEqual(logLines(f, "calls"), []);
  const { output } = succeeded(f);
  writeFileSync(join(String(output), "private.txt"), "not part of the capture");
  assert.equal(reviewOut(f).ok, true);
  const dir = flagValue(callOf(f, "self").args, "--add-dir");
  for (const side of ["self", "independent"]) {
    const { args, stdin, files } = callOf(f, side);
    assert.equal(flagValue(args, "--add-dir"), dir);
    const media = join(String(output), "review");
    assert.equal(args[args.indexOf("--add-dir") + 2], media);
    assert.ok(!args.includes(String(output)));
    assert.ok(stdin.includes(join(media, "list.png")));
    assert.ok(!stdin.includes("capture.ts"));
    assert.deepEqual(files, ["changes.diff"]);
    assert.deepEqual(readdirSync(media), ["list.png"]);
    assert.deepEqual(readFileSync(join(media, "list.png")), PNG);
  }
  assert.ok(!existsSync(dir));
  changeView(f);
  assertStopped(review(f), "not-captured");
});

for (const name of ["private.txt", "capture.ts"]) {
  test(`review refuses a changed evidence directory before sharing it: ${name}`, () => {
    const f = capturing();
    const { output } = succeeded(f);
    writeFileSync(join(String(output), "review", name), "unexpected");
    fakeReviewer(f, CLEAN);
    assertStopped(review(f), "not-captured");
    assert.deepEqual(logLines(f, "calls"), []);
  });
}

const mismatchedReport = "Capture report does not match review files.";
for (const [command, detail, scenario] of [
  [
    `ln -s "$LOGS/shot.png" "$last/list.png"\n${reportMedia("list.png")}`,
    "Invalid capture output: list.png",
  ],
  [
    `: > "$last/list.png"\n${reportMedia("list.png")}`,
    "Empty capture file: list.png",
  ],
  [`echo '[null]' > "$last.json"`, "Invalid capture name"],
  [
    `echo shot > "$last/list.png"
echo '["list.png"]' > "$LOGS/redirect.json"
ln -s "$LOGS/redirect.json" "$last.json"`,
    "Capture succeeded without required media",
    "redirected report",
  ],
  [reportMedia("../launch.json"), mismatchedReport, "outside path"],
  [
    `echo shot > "$last/list.png"\n${reportMedia("other.png")}`,
    mismatchedReport,
    "different name",
  ],
  [
    `echo secret > "$last/debug.log"\n${WRITE_PNG}`,
    mismatchedReport,
    "unreported file",
  ],
  [
    `echo shot > "$last/list.png"\n${reportMedia("list.png", "list.png")}`,
    mismatchedReport,
    "duplicate name",
  ],
  [
    `echo other > "$last/other.png"\necho '\x1e["other.png"]'`,
    "Capture succeeded without required media",
  ],
]) {
  test(`review rejects invalid capture output: ${scenario ?? detail}`, () => {
    const f = capturing(command);
    const out = assertStopped(captureAt(f), "invalid-capture");
    assert.equal(out.detail, "Error: " + detail);
    assert.equal(capturesOf(f)[0].outcome, "invalid_media");
    assertStopped(review(f), "not-captured");
  });
}

test("capture rejects a redirected review directory and retries in a fresh one", () => {
  const f = capturing(`mv "$last" "$last.saved"
ln -s "$last.saved" "$last"
${WRITE_PNG}`);
  const out = assertStopped(captureAt(f), "invalid-capture");
  assert.equal(out.detail, "Error: Invalid review directory");
  assert.equal(capturesOf(f)[0].outcome, "invalid_media");
  fakeCapture(f, WRITE_PNG);
  const retry = succeeded(f);
  assert.notEqual(retry.output, out.output);
  assert.equal(retry.n, 2);
});

test("the tack adapter reports unavailable when Chromium is not installed", () => {
  const f = captureReady(WRITE_SCREEN);
  const out = assertStopped(
    captureAt(f, {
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
  {
    await using waiting = spawnLaunch(
      f,
      {
        action: "capture",
        worktree: worktreeOf(f),
      },
      { cleanup: () => killPids(pidsIn(f, "background")) },
    );
    const before = launchFile(f);
    assert.ok(await waitFor(() => pidsIn(f, "background").length === 1, 10000));
    await waiting.stop("SIGKILL");
    assert.match(
      String(assertStopped(agree(f), "child-left-running").detail),
      /capture, check or proof/,
    );
    assert.equal(launchFile(f), before);
  }
  await assertAllEnded(() => pidsIn(f, "background"));
  assertSucceeded(agree(f));
});
