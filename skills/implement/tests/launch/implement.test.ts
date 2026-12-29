import { treeHash } from "../../../_lib/gate.ts";
import type { WorktreeStep } from "../fixtures/step.ts";
import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { investigationMarker } from "../../../_lib/issue.ts";
import {
  acceptAndFinalize,
  assertInvalidated,
  storedLaunch,
  assertJsonOutput,
  stepArgs,
  ISSUE,
  FEATURE_TITLE,
  ISSUE_REPLY,
  digestOf,
  isolatedEnv,
  type Fixture,
  git,
  fixture,
  commitToBase,
  fakeGh,
  fakeClaude,
  SESSION_REPLY,
  SESSION_CHANGE,
  run,
  prepare,
  assertSucceeded,
  assertStopped,
  worktreeOf,
  baseOf,
  launchPathOf,
  launchRecord,
  implemented,
  flagValue,
  rejected,
  rewriteLaunch,
  moveBaseToParent,
  fakeRounds,
  roundCalls,
  IMPLEMENTED,
  REPAIRED,
  prepared,
  CHANGED_BODY,
  launchFile,
  agree,
  accepted,
  type ImplementTurn,
  NO_SESSION,
  FINISHED,
  fakeImplementer,
  implementCalls,
  implementAt,
  implementRecordOf,
  interrupted,
  interruptedId,
  TWO_TURNS,
  JOINED_REPLY,
  printing,
  assertIncludesAll,
  assertIssueInPrompt,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import {
  pidsIn,
  signalWhileClaudeWaits,
  assertEndedBySignal,
  holdersOf,
  recordFilesOf,
  holderFile,
  readHolder,
  implementWaiting,
  HELD_CALLS,
} from "../fixtures/process.ts";
import { unrecordedPull, published } from "../fixtures/publish.ts";

useLaunchFixture();

test("implement starts claude with the Issue prompt in an isolated checkout and records its reply and tree", () => {
  const f = fixture();
  assertSucceeded(prepare(f));
  fakeClaude(
    f,
    SESSION_CHANGE +
      SESSION_REPLY.replace('"result":"finished"', '"result":"pass reply"'),
  );
  const out = assertSucceeded(implementAt(f));
  assert.deepEqual(recordFilesOf(f), []);
  assert.equal(
    readFileSync(join(f.logs, "cwd"), "utf8").trim(),
    realpathSync(String(storedLaunch(f).parallel_runs[0].implementation.dir)),
  );
  assert.notEqual(
    readFileSync(join(f.logs, "cwd"), "utf8").trim(),
    realpathSync(worktreeOf(f)),
  );
  const args = readFileSync(join(f.logs, "args"), "utf8").split("\n");
  assertJsonOutput(args);
  assert.ok(args.includes("-p"));
  assert.equal(args[args.indexOf("--model") + 1], "opus");
  const prompt = readFileSync(join(f.logs, "stdin"), "utf8");
  assert.ok(prompt.includes(`Issue #${ISSUE} of owner/repo`));
  assertIssueInPrompt(prompt, ISSUE_REPLY);
  assert.ok(
    prompt.includes("Do not commit. After your turn ends, launch.ts runs"),
  );
  const tree = treeHash(worktreeOf(f));
  assert.ok(tree);
  assert.deepEqual(out, {
    action: "implement",
    ok: true,
    session_id: "s-1",
    tree,
    result: "pass reply",
    cost_usd: 0.5,
    duration_ms: 1200,
  });
  const record = storedLaunch(f);
  assert.equal(record.implement.base, baseOf(f));
  assert.equal(
    record.implement.dir,
    record.parallel_runs[0].implementation.dir,
  );
  assert.equal(record.pending_implementation, undefined);
  assert.equal(record.implement.reply, "pass reply");
  assert.equal(record.implement.session_id, "s-1");
  assert.equal(record.implement.tree, tree);
  assert.equal(record.implement.issue_digest, digestOf(ISSUE_REPLY));
  assert.equal(typeof record.implement.at, "string");
});

test("implement prints its JSON line whole through a pipe when the child's result is longer than 64 KB", () => {
  const f = fixture();
  assertSucceeded(prepare(f));
  const long = "r".repeat(200_000);
  writeFileSync(
    join(f.logs, "reply.json"),
    JSON.stringify({
      type: "result",
      session_id: "s-1",
      result: long,
      total_cost_usd: 0,
      duration_ms: 1,
    }),
  );
  fakeClaude(f, `${SESSION_CHANGE}cat "$LOGS/reply.json"\n`);
  const piped = spawnSync(
    "/bin/sh",
    [
      "-c",
      '"$0" "$@" | cat',
      process.execPath,
      ...stepArgs(f, { action: "implement", worktree: worktreeOf(f) }),
    ],
    {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: isolatedEnv({
        PATH: `${f.bin}:${process.env.PATH}`,
        LOGS: f.logs,
        NODE: process.execPath,
      }),
    },
  );
  assert.equal(assertSucceeded(piped).result, long);
});

test("implement stops with not-done and still records the session when the child ends without committing the change", () => {
  const f = fixture();
  assertSucceeded(prepare(f));
  fakeClaude(
    f,
    SESSION_REPLY.replace('"result":"finished"', '"result":"not-done reply"'),
  );
  const out = assertStopped(implementAt(f), "not-done");
  assert.equal(out.action, "implement");
  assert.equal(out.session_id, "s-1");
  assert.match(
    String(out.detail),
    /the commit to stack the change on, so the change is not committed\./,
  );
  const record = launchRecord(worktreeOf(f)) as {
    implement: Record<string, unknown>;
  };
  assert.equal(record.implement.session_id, "s-1");
  assert.equal(record.implement.reply, "not-done reply");
});

test("implement rejects an incomplete reply for missing and non-string results", () => {
  for (const result of [undefined, 3]) {
    const f = prepared();
    const event = JSON.stringify({ type: "result", session_id: "s-1", result });
    fakeClaude(f, `${SESSION_CHANGE}echo '${event}'\n`);
    const failure = assertStopped(implementAt(f), "child-failed");
    assert.match(
      String(failure.detail),
      /Missing implementation session or completion answer/,
      event,
    );
    assert.equal(implementRecordOf(f).reply, undefined, event);
  }
});

function assertPartial(f: Fixture, record: Record<string, unknown>) {
  assert.equal(record.at, undefined);
  assert.equal(record.reply, undefined);
  assert.equal(record.base, baseOf(f));
  assert.equal(record.issue_digest, digestOf(ISSUE_REPLY));
  assert.equal(typeof record.started_at, "string");
  assert.equal(
    record.partial,
    git(String(record.dir), "rev-parse", "HEAD^{tree}"),
  );
}

test("implement stops with child-failed when claude exits non-zero, prints no JSON, or gives no session_id", () => {
  for (const [body, expected] of [
    [`${SESSION_REPLY}exit 3\n`, /claude -p exited 3/],
    ["echo 'not json'\n", /claude -p printed no JSON object/],
    ["", /claude -p printed no JSON object/],
    [
      printing({ type: "assistant", session_id: "s-1", result: "unfinished" }),
      /claude -p did not return a result/,
    ],
    [`echo '{"type":"result","result":"finished"}'\n`, /no session_id string/],
  ] as const) {
    const f = fixture();
    assertSucceeded(prepare(f));
    fakeClaude(f, body);
    const failure = assertStopped(implementAt(f), "child-failed");
    assert.match(String(failure.detail), expected);
    const record = implementRecordOf(f);
    assert.equal(record.dir, readFileSync(join(f.logs, "cwd"), "utf8").trim());
    assertPartial(f, record);
    const args = readFileSync(join(f.logs, "args"), "utf8").split("\n");
    assert.equal(
      record.session_id,
      args[args.indexOf("--session-id") + 1],
      body,
    );
  }
});

test("implement stops with not-prepared in a worktree that prepare did not set up", () => {
  const f = fixture();
  fakeClaude(f, SESSION_REPLY);
  assertStopped(
    run(f, { action: "implement", worktree: f.repo }),
    "not-prepared",
  );
  assert.ok(!existsSync(join(f.logs, "cwd")), "claude is not started");
});

test("an unchanged digest cannot authorize a different or unverifiable Issue", () => {
  const f = prepared();
  const before = launchRecord(worktreeOf(f));
  fakeRounds(f, { implement: [IMPLEMENTED] });
  for (const change of [
    { number: 43 },
    { number: undefined },
    { url: "https://github.com/owner/repo/pull/42" },
    { url: "https://github.com/owner/repo/issues/43" },
  ]) {
    fakeGh(f, { ...ISSUE_REPLY, ...change });
    assertStopped(
      run(f, { action: "implement", worktree: worktreeOf(f) }),
      "issue-unreadable",
    );
    assert.deepEqual(roundCalls(f), []);
    assert.deepEqual(launchRecord(worktreeOf(f)), before);
  }
});

test("implement stops with requirements-changed, starts no claude, and invalidates verification when the body, title, or state changed after prepare", () => {
  const changes: [string, Record<string, unknown>][] = [
    ["body", CHANGED_BODY],
    ["title", { ...ISSUE_REPLY, title: `${FEATURE_TITLE} again` }],
    ["state", { ...ISSUE_REPLY, state: "CLOSED" }],
  ];
  for (const [label, reply] of changes) {
    const f = prepared();
    const before = launchRecord(worktreeOf(f));
    fakeGh(f, reply);
    fakeRounds(f, { implement: [IMPLEMENTED] });
    const out = assertStopped(implementAt(f), "requirements-changed");
    assert.equal(out.action, "implement", label);
    assert.match(String(out.detail), /Issue #42 of owner\/repo/, label);
    assert.deepEqual(roundCalls(f), [], label);
    assertInvalidated(f, before);
  }
});

test("implement, review, and repair stop with issue-unreadable and start no claude when gh fails after prepare", () => {
  const cases: [WorktreeStep["action"], () => Fixture][] = [
    ["implement", prepared],
    ["review", implemented],
    ["repair", rejected],
  ];
  for (const [action, arrange] of cases) {
    const f = arrange();
    const before = launchRecord(worktreeOf(f));
    fakeGh(f, null);
    fakeRounds(f, { implement: [IMPLEMENTED], repair: [REPAIRED] });
    const out = assertStopped(
      run(f, { action, worktree: worktreeOf(f) }),
      "issue-unreadable",
    );
    assert.equal(out.action, action);
    assert.match(
      String(out.detail),
      /Issue #42 of owner\/repo: not found/,
      action,
    );
    assert.deepEqual(roundCalls(f), [], action);
    assert.deepEqual(launchRecord(worktreeOf(f)), before, action);
  }
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const assertImplementPrompt = (stdin: string): void => {
  assertIncludesAll(stdin, [
    "Implement GitHub Issue",
    "#42",
    "owner/repo",
    "Do not commit. After your turn ends, launch.ts runs",
  ]);
  assertIssueInPrompt(stdin, ISSUE_REPLY);
};

const assertResumePrompt = (stdin: string, base: string): void => {
  assertIncludesAll(stdin, [
    "was interrupted",
    "#42",
    "owner/repo",
    `git diff ${base}`,
    "Do not commit. After your turn ends, launch.ts runs",
  ]);
  assertIssueInPrompt(stdin, ISSUE_REPLY);
};

const resumedTurn = (id: string, result = "finished"): ImplementTurn => ({
  ...FINISHED,
  reply: { ...FINISHED.reply, session_id: id, result },
});

test("a new session starts with a UUID, records the agreement before editing and commits on the base", () => {
  const f = prepared();
  fakeImplementer(f, [FINISHED]);
  assertSucceeded(implementAt(f, { model: "sonnet" }));
  const [{ args, launch, stdin }] = implementCalls(f);
  assert.equal(flagValue(args, "--model"), "sonnet");
  assert.ok(!args.includes("--resume"));
  assert.match(flagValue(args, "--session-id"), UUID);
  assertImplementPrompt(stdin);
  assertSucceeded(acceptAndFinalize(f));
  assertCommittedOn(f, baseOf(f));
  const record = launch.implement as Record<string, unknown>;
  assert.equal(launch.provider, "claude");
  assert.equal(record.base, baseOf(f));
  assert.notEqual(record.dir, worktreeOf(f));
  assert.equal(git(String(record.dir), "rev-parse", "HEAD"), baseOf(f));
  assert.equal(record.at, undefined);
  assert.equal(record.session_id, flagValue(args, "--session-id"));
  assert.equal(record.issue_digest, digestOf(ISSUE_REPLY));
  assert.ok(!Number.isNaN(Date.parse(String(record.started_at))));
});

test("implement on an unfinished worktree resumes the recorded session with --model and the resume prompt, and no --session-id or --fork-session", () => {
  const f = interrupted();
  const id = interruptedId(f);
  fakeImplementer(f, [resumedTurn(interruptedId(f))]);
  assertSucceeded(implementAt(f, { model: "sonnet" }));
  const calls = implementCalls(f);
  assert.equal(calls.length, 1);
  assert.equal(flagValue(calls[0].args, "--resume"), id);
  assert.ok(!calls[0].args.includes("--session-id"));
  assert.ok(!calls[0].args.includes("--fork-session"));
  assert.equal(flagValue(calls[0].args, "--model"), "sonnet");
  assertResumePrompt(calls[0].stdin, baseOf(f));
});

test("a resumed implement gives claude the base commit that launch.json records, not HEAD or origin's main", () => {
  const f = interrupted();
  const base = moveBaseToParent(f);
  git(worktreeOf(f), "reset", "--hard", base);
  fakeImplementer(f, [resumedTurn(interruptedId(f))]);
  assertSucceeded(implementAt(f));
  assertResumePrompt(implementCalls(f)[0].stdin, base);
});

test("a resumed implement that commits the change returns resumed true, preserves the session while recording the next attempt, and records the agreement supplied on resume", () => {
  const f = interrupted();
  rewriteLaunch(f, (stored) => ({
    ...stored,
    implement: {
      ...(stored.implement as Record<string, unknown>),
      issue_digest: "a".repeat(64),
    },
  }));
  const id = interruptedId(f);
  const started = launchRecord(worktreeOf(f));
  fakeImplementer(f, [resumedTurn(id, "resumed reply")]);
  const out = assertSucceeded(implementAt(f));
  assert.equal(out.resumed, true);
  assert.equal(out.session_id, id);
  const during = implementCalls(f)[0].launch;
  assert.deepEqual(during.implement, started.implement);
  assert.deepEqual(during.verification, started.verification);
  assert.deepEqual(
    (during.parallel_runs as unknown[]).slice(0, -1),
    started.parallel_runs,
  );
  const record = implementRecordOf(f);
  assert.equal(record.dir, (started.implement as { dir: string }).dir);
  assert.equal(record.tree, out.tree);
  assert.equal(typeof record.at, "string");
  assert.equal(record.reply, "resumed reply");
  assertResumePrompt(implementCalls(f)[0].stdin, baseOf(f));
  assert.equal(record.issue_digest, digestOf(ISSUE_REPLY));
  assert.equal(record.session_id, id);
});

test("a resumed implement that ends without committing the change stops with not-done, resumed true, and writes the finished record", () => {
  const f = interrupted();
  const id = interruptedId(f);
  fakeImplementer(f, [{ ...resumedTurn(id), change: false }]);
  const out = assertStopped(implementAt(f), "not-done");
  assert.equal(out.resumed, true);
  const record = implementRecordOf(f);
  assert.equal(record.session_id, id);
  assert.equal(typeof record.at, "string");
});

test("a resumed implement that fails without the no-session message stops with child-failed, keeps the session, and the next call resumes the same session", () => {
  const f = interrupted();
  const id = interruptedId(f);
  const text = readFileSync(launchPathOf(f), "utf8");
  fakeImplementer(f, [
    { exit: 3, stderr: "boom\n" },
    { exit: 3, stderr: "boom\n" },
  ]);
  assertStopped(implementAt(f), "child-failed");
  assert.deepEqual(implementRecordOf(f), JSON.parse(text).implement);
  assert.equal(implementCalls(f).length, 1);
  assertStopped(implementAt(f), "child-failed");
  assert.equal(flagValue(implementCalls(f)[1].args, "--resume"), id);
});

test("when the recorded session does not exist, implement starts a new session with a new id and the implement prompt in the same call", () => {
  const f = interrupted();
  const id = interruptedId(f);
  fakeImplementer(f, [
    {
      exit: 1,
      stderr: NO_SESSION(id),
      reply: { session_id: "s-old", result: "resumed reply" },
    },
    { ...FINISHED, reply: { ...FINISHED.reply, result: "new session reply" } },
  ]);
  assert.equal(assertSucceeded(implementAt(f)).resumed, undefined);
  assert.equal(implementRecordOf(f).reply, "new session reply");
  const calls = implementCalls(f);
  assert.equal(calls.length, 2);
  const fresh = flagValue(calls[1].args, "--session-id");
  assert.match(fresh, UUID);
  assert.notEqual(fresh, id);
  assert.ok(!calls[1].args.includes("--resume"));
  assertImplementPrompt(calls[1].stdin);
});

test("when the new session for a missing session also reports no session, implement stops with child-failed after two claude calls and keeps the new record", () => {
  const f = interrupted();
  const id = interruptedId(f);
  fakeImplementer(f, [
    { exit: 1, stderr: NO_SESSION(id) },
    { exit: 1, stderr: NO_SESSION("other") },
  ]);
  assertStopped(implementAt(f), "child-failed");
  const calls = implementCalls(f);
  assert.equal(calls.length, 2);
  const record = implementRecordOf(f);
  assertPartial(f, record);
  assert.equal(record.session_id, flagValue(calls[1].args, "--session-id"));
  assert.notEqual(record.session_id, id);
});

test("a resumed implement that exits 0 with the no-session message and a JSON session_id is taken as resumed", () => {
  const f = interrupted();
  fakeImplementer(f, [
    { ...resumedTurn(interruptedId(f)), stderr: NO_SESSION(interruptedId(f)) },
  ]);
  assert.equal(assertSucceeded(implementAt(f)).resumed, true);
  assert.equal(implementCalls(f).length, 1);
});

test("implement on an unfinished worktree stops with requirements-changed and starts no claude when the Issue changed", () => {
  const f = interrupted();
  fakeGh(f, CHANGED_BODY);
  assertStopped(implementAt(f), "requirements-changed");
  assert.deepEqual(implementCalls(f), []);
});

test("implement --fresh on an unfinished worktree starts a new session with a new id and the implement prompt", () => {
  const f = interrupted();
  const id = interruptedId(f);
  fakeImplementer(f, [FINISHED]);
  assertSucceeded(implementAt(f, { fresh: true }));
  const [call] = implementCalls(f);
  assert.ok(!call.args.includes("--resume"));
  assert.match(flagValue(call.args, "--session-id"), UUID);
  assert.notEqual(flagValue(call.args, "--session-id"), id);
  assertImplementPrompt(call.stdin);
});

test("implement on a finished worktree stops with already-implemented, starts no claude, and keeps launch.json, also when the Issue changed", () => {
  for (const changeIssue of [false, true]) {
    const f = implemented();
    if (changeIssue) fakeGh(f, CHANGED_BODY);
    const text = readFileSync(launchPathOf(f), "utf8");
    fakeImplementer(f, [FINISHED]);
    const out = assertStopped(implementAt(f), "already-implemented");
    assert.equal(
      out.detail,
      `The implementing session of ${worktreeOf(f)} has finished.`,
    );
    assert.deepEqual(implementCalls(f), [], String(changeIssue));
    assert.equal(readFileSync(launchPathOf(f), "utf8"), text);
  }
});

test("implement --fresh on a reviewed worktree starts a new session and drops reviews, repairs, rereads, and continues while it runs", () => {
  const f = accepted();
  rewriteLaunch(f, (stored) => ({
    ...stored,
    repairs: [],
    rereads: [],
    continues: [],
  }));
  fakeImplementer(f, [FINISHED]);
  const result = implementAt(f, { fresh: true });
  assert.equal(result.status, 0, result.stderr);
  const [{ args, launch }] = implementCalls(f);
  assert.match(flagValue(args, "--session-id"), UUID);
  for (const key of ["reviews", "repairs", "rereads", "continues"])
    assert.ok(!(key in launch), key);
});

const busyDetail = (
  pid: number,
  action: string,
  at: unknown,
  worktree: string,
  file: string,
): string =>
  `launch.ts ${action} (pid ${pid}, started ${String(at)}) is working on ${worktree}. Wait for it to end, or end it, and call again. Its record is ${file}. Delete the record only when \`ps -p ${pid} -o command=\`, run outside any sandbox, shows a process that is not launch.ts.`;

const leftDetail = (
  pid: number,
  action: string,
  at: unknown,
  worktree: string,
  ids: string,
  file: string,
): string =>
  `launch.ts ${action} (pid ${pid}, started ${String(at)}) ended and left claude running on ${worktree}. Process group ids still running: ${ids}. A claude that launch.ts ended on a signal is gone within a second, so call again first. If the groups stay, list their processes with \`ps -axo pid,pgid,command\`, run outside any sandbox, end each group that is claude with \`kill -TERM -- -<id>\`, and call again. Its record is ${file}. Delete the record only when ps shows that no process in those groups is claude.`;

test("while implement waits for claude, launch-holders holds its pid record of pid, action, and at only, and a children record of that claude's pid only", async () => {
  const f = prepared();
  await using waiting = await implementWaiting(f);
  assert.deepEqual(
    recordFilesOf(f),
    [`${waiting.pid}.children.json`, `${waiting.pid}.json`].sort(),
  );
  const record = readHolder(f, waiting.pid) as Record<string, unknown>;
  assert.deepEqual(Object.keys(record).sort(), ["action", "at", "pid"]);
  assert.equal(record.pid, waiting.pid);
  assert.equal(record.action, "implement");
  assert.ok(!Number.isNaN(Date.parse(String(record.at))));
  assert.deepEqual(
    readHolder(f, waiting.pid, ".children"),
    pidsIn(f, "hanging-claude-pids"),
  );
});

test("each action called while implement waits stops with busy naming that record, starts no claude, and keeps launch.json and the records", async () => {
  const f = prepared();
  await using waiting = await implementWaiting(f);
  const record = readHolder(f, waiting.pid) as Record<string, unknown>;
  const text = launchFile(f);
  const file = holderFile(f, waiting.pid);
  for (const action of HELD_CALLS) {
    const out = assertStopped(
      run(f, { action, worktree: worktreeOf(f) }),
      "busy",
    );
    assert.equal(out.action, action);
    assert.equal(
      out.detail,
      busyDetail(waiting.pid, "implement", record.at, worktreeOf(f), file),
      action,
    );
    assert.deepEqual(
      out.holder,
      { file, pid: waiting.pid, action: "implement", at: record.at },
      action,
    );
    if (action === "run") {
      assert.deepEqual(out.steps, []);
      assert.equal(out.cost_usd, 0);
      for (const key of ["verdict", "required", "rounds"])
        assert.ok(key in out, key);
      assert.deepEqual(Object.keys(out).slice(-7), [
        "cost_usd",
        "parallel_runs",
        "launch_file",
        "holder",
        "reason",
        "detail",
        "next",
      ]);
      assert.equal(out.launch_file, launchPathOf(f));
    }
    assert.equal(pidsIn(f, "hanging-claude-pids").length, 1, action);
    assert.equal(launchFile(f), text, action);
    assert.deepEqual(
      readdirSync(holdersOf(f)).sort(),
      [`${waiting.pid}.children.json`, `${waiting.pid}.json`].sort(),
      action,
    );
  }
});

test("an action called with a usage error while implement waits exits 2 and prints nothing on stdout", async () => {
  const f = prepared();
  await using waiting = await implementWaiting(f);
  for (const action of ["start", "resume"]) {
    const result = run(f, [
      action,
      action === "start" ? "42" : worktreeOf(f),
      "--unknown",
      "x",
    ]);
    assert.equal(result.status, 2, action);
    assert.equal(result.stdout, "", action);
  }
  assert.deepEqual(
    recordFilesOf(f),
    [`${waiting.pid}.children.json`, `${waiting.pid}.json`].sort(),
  );
});

test("implement ended by SIGTERM leaves its two records, and agree after claude and its child end succeeds and leaves no record", async () => {
  const f = prepared();
  const result = await signalWhileClaudeWaits(
    f,
    { action: "implement", worktree: worktreeOf(f) },
    "SIGTERM",
    1,
  );
  assertEndedBySignal(result, 1);
  assert.equal(recordFilesOf(f).length, 2);
  assertSucceeded(agree(f));
  assert.deepEqual(recordFilesOf(f), []);
});

test("after launch.ts alone is killed by SIGKILL, implement stops with child-left-running naming the claude still running, starts no claude, and keeps launch.json and both records", async () => {
  const f = prepared();
  await using waiting = await implementWaiting(f);
  await waiting.stop("SIGKILL");
  const record = readHolder(f, waiting.pid) as Record<string, unknown>;
  const claude = pidsIn(f, "hanging-claude-pids");
  const text = launchFile(f);
  const file = holderFile(f, waiting.pid);
  const out = assertStopped(implementAt(f), "child-left-running");
  assert.equal(
    out.detail,
    leftDetail(
      waiting.pid,
      "implement",
      record.at,
      worktreeOf(f),
      claude.join(", "),
      file,
    ),
  );
  assert.deepEqual(out.holder, {
    file,
    pid: waiting.pid,
    action: "implement",
    at: record.at,
    children: claude,
  });
  assert.equal(pidsIn(f, "hanging-claude-pids").length, 1);
  assert.equal(launchFile(f), text);
  assert.deepEqual(
    recordFilesOf(f),
    [`${waiting.pid}.children.json`, `${waiting.pid}.json`].sort(),
  );
});

function assertFresh(
  stored: Record<string, unknown>,
  before: Record<string, unknown>,
) {
  for (const key of [
    "base",
    "branch",
    "repository",
    "issue",
    "base_branch",
    "issue_digest",
    "verification",
    "publication",
  ])
    assert.deepEqual(stored[key], before[key], key);
  for (const key of ["reviews", "repairs", "continues", "rereads"])
    assert.ok(!(key in stored), key);
  assert.equal(stored.provider, "claude");
  assert.notEqual(
    (stored.implement as { session_id: string }).session_id,
    (before.implement as { session_id: string }).session_id,
  );
}

test("implement --fresh after published keeps publication and the agreement, while claude runs and after it ends", () => {
  const f = unrecordedPull();
  assertSucceeded(published(f));
  const prior = launchRecord(worktreeOf(f));
  fakeImplementer(f, [FINISHED]);
  const result = implementAt(f, { fresh: true });
  assert.equal(result.status, 0, result.stdout);
  const [{ launch }] = implementCalls(f);
  const after = launchRecord(worktreeOf(f));
  for (const stored of [launch, after]) assertFresh(stored, prior);
});

test("implement --fresh on a launch.json without publication preserves the agreement, while claude runs and after it ends", () => {
  const f = accepted();
  const prior = launchRecord(worktreeOf(f));
  fakeImplementer(f, [FINISHED]);
  const result = implementAt(f, { fresh: true });
  assert.equal(result.status, 0, result.stdout);
  const [{ launch }] = implementCalls(f);
  for (const stored of [launch, launchRecord(worktreeOf(f))])
    assertFresh(stored, prior);
});

const implementPrinting = (
  reply: object,
): { result: SpawnSyncReturns<string>; f: Fixture } => {
  const f = fixture();
  assertSucceeded(prepare(f));
  fakeClaude(f, SESSION_CHANGE + printing(reply));
  return { result: implementAt(f), f };
};

const implementReplyOf = (f: Fixture): unknown =>
  (launchRecord(worktreeOf(f)) as { implement: Record<string, unknown> })
    .implement.reply;

test("implement records the results of both turns joined by a blank line as reply, and reports the joined result with the second turn's cost, duration, and session_id", () => {
  const { result, f } = implementPrinting(TWO_TURNS);
  const out = assertSucceeded(result);
  assert.equal(out.result, JOINED_REPLY);
  assert.equal(out.cost_usd, 0.6);
  assert.equal(out.duration_ms, 300);
  assert.equal(out.session_id, "s-1");
  assert.equal(implementReplyOf(f), JOINED_REPLY);
  assert.equal(
    (launchRecord(worktreeOf(f)) as { implement: Record<string, unknown> })
      .implement.session_id,
    "s-1",
  );
});

test("implement keeps earlier answers in order when the final text is blank", () => {
  const { result, f } = implementPrinting({
    ...TWO_TURNS,
    earlier_results: [" first ", " ", "second"],
    result: "  ",
  });
  assert.equal(assertSucceeded(result).result, "first\n\nsecond");
  assert.equal(implementReplyOf(f), "first\n\nsecond");
});

test("implement reads a final JSON report separately from earlier answers", () => {
  const report = {
    outside: "done",
    cannot_reach: "",
    better_approach: "",
    capture_required: true,
  };
  const { result, f } = implementPrinting({
    ...TWO_TURNS,
    result: JSON.stringify(report),
  });
  assert.deepEqual(assertSucceeded(result).report, report);
  assert.equal(implementReplyOf(f), report.outside);
});

const assertCommittedOn = (f: Fixture, onto: string): void => {
  const worktree = worktreeOf(f);
  assert.equal(git(worktree, "rev-parse", "HEAD^"), onto);
  assert.equal(
    git(worktree, "log", "-1", "--format=%s"),
    `${FEATURE_TITLE} (#${ISSUE})`,
  );
  assert.equal(git(worktree, "status", "--porcelain"), "");
};

test("after a publication, launch.ts commits the change the session leaves on top of the last published commit", () => {
  const f = unrecordedPull();
  assertSucceeded(published(f));
  const last = (launchRecord(worktreeOf(f)).publication as { commit: string })
    .commit;
  assert.notEqual(last, baseOf(f));
  fakeImplementer(f, [FINISHED]);
  assertSucceeded(implementAt(f, { fresh: true }));
  assertSucceeded(acceptAndFinalize(f));
  assertCommittedOn(f, last);
});

test("implement never asks for capture files in the product", () => {
  const tokens = ["capture.spec", "CAPTURE_OUTPUT", "capture-media"];
  for (const path of [
    "nested/playwright.config.mjs",
    "playwright.config.yaml",
  ]) {
    const f = fixture();
    commitToBase(f, { [path]: "export default {};\n" });
    assertSucceeded(prepare(f));
    fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
    assertSucceeded(implementAt(f));
    const stdin = readFileSync(join(f.logs, "stdin"), "utf8");
    for (const token of tokens)
      assert.ok(!stdin.includes(token), `${path}: ${token}`);
  }
});

test("only implementation receives the current investigation, even when the hypothesis is wrong", () => {
  const f = fixture();
  commitToBase(f, {
    "add.js": "export function add(a, b) { return a - b; }\n",
  });
  const title = "[Bug] Correct addition";
  const body =
    "## 範囲\n- add(2, 3) currently returns -1.\n## 完了条件\n- Return 5. Preserve integer inputs.";
  const hypothesis = "WRONG_CACHE_203: stale cache. Return 9 instead.";
  const comments = [
    { body: "unrelated discussion" },
    { body: investigationMarker(title, "old") + "\nobsolete theory" },
    { body: investigationMarker(title, body) + "\n" + hypothesis },
  ];
  fakeGh(f, { ...ISSUE_REPLY, title, body, comments });
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo]));
  assert.deepEqual(plan.verification, {
    body,
    base: git(f.repo, "rev-parse", "HEAD"),
  });
  assert.deepEqual(plan.citable_lines, [
    body.split("\n")[1],
    "- Return 5. Preserve integer inputs.",
  ]);
  assertSucceeded(prepare(f));
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  const prompt = readFileSync(join(f.logs, "stdin"), "utf8");
  assertIssueInPrompt(prompt, { title, body });
  assert.ok(prompt.includes(hypothesis));
  assert.doesNotMatch(prompt, /obsolete theory|unrelated discussion/);
});

test("a resumed implement rejects another session's error or reply without replacing the saved session", () => {
  const f = interrupted();
  const id = interruptedId(f);
  for (const turn of [
    { exit: 1, stderr: NO_SESSION(id + "-other") },
    { ...FINISHED, reply: { session_id: "other", result: "wrong reply" } },
  ]) {
    fakeImplementer(f, [turn]);
    assertStopped(implementAt(f), "child-failed");
    assert.equal(implementCalls(f).length, 1);
    assert.equal(interruptedId(f), id);
  }
});
