import type { WorktreeStep } from "../fixtures/step.ts";
import { spawnSync, spawn } from "node:child_process";
import {
  closeSync,
  openSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import * as fc from "fast-check";
import { hold } from "../../scripts/launch/lock.ts";
import { writeLaunch } from "../../scripts/launch/state.ts";
import {
  assertSucceeded,
  fixture,
  assertStopped,
  worktreeOf,
  rejected,
  prepared,
  launchFile,
  launchPathOf,
  agree,
  FINISHED,
  fakeImplementer,
  implementCalls,
  implementAt,
  type Fixture,
  implemented,
  unfinished,
  storedLaunch,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import {
  pidsIn,
  isRunning,
  waitFor,
  holdersOf,
  recordFilesOf,
  holderFile,
  groupRunning,
  implementWaiting,
  signalWhileClaudeWaits,
  assertEndedBySignal,
} from "../fixtures/process.ts";
import { agreedAfterChange } from "../fixtures/publish.ts";

import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createTempDir, removeTempDir } from "../../../_lib/sweep-temp-dirs.ts";
import { gatedCommand, runInGroup, endGroup } from "../../scripts/processes.ts";

useLaunchFixture();

test("a launcher dying before registration never starts the requested command", () => {
  const root = createTempDir("launch-gate-");
  try {
    const args = gatedCommand("/bin/sh", ["-c", "touch started"]);
    const result = spawnSync("/bin/sh", args, { cwd: root, input: "" });
    assert.equal(result.status, 125);
    assert.ok(!existsSync(join(root, "started")));
  } finally {
    removeTempDir(root);
  }
});

test("PID reuse and an orphan empty reservation allow a fresh hold", () => {
  const root = createTempDir("launch-owner-");
  try {
    const dir = join(root, "launch-holders");
    mkdirSync(dir);
    for (const owner of [false, true]) {
      writeFileSync(join(dir, process.pid + ".children.json"), "[]");
      if (owner)
        writeFileSync(
          join(dir, process.pid + ".json"),
          JSON.stringify({
            pid: process.pid,
            action: "run",
            at: "2000-01-01T00:00:00Z",
          }),
        );
      const held = hold(root, "resume", root);
      assert.ok("release" in held);
      held.release();
      const next = hold(root, "resume", root);
      assert.ok("release" in next);
      const file = join(dir, process.pid + ".children.json");
      const before = readFileSync(file, "utf8");
      held.started(process.pid);
      assert.equal(readFileSync(file, "utf8"), before);
      held.ended();
      held.release();
      assert.equal(readFileSync(file, "utf8"), before);
      next.release();
    }
  } finally {
    removeTempDir(root);
  }
});

test("release preserves a live process group after its leader exits", async () => {
  const root = createTempDir("launch-group-");
  const child = spawn("/bin/sh", ["-c", "sleep 20 & echo $! > pid; wait"], {
    cwd: root,
    detached: true,
    stdio: "ignore",
  });
  const pid = child.pid!;
  try {
    const held = hold(root, "resume", root);
    assert.ok("release" in held);
    held.started(pid);
    assert.ok(await waitFor(() => existsSync(join(root, "pid")), 2000));
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    held.ended();
    held.release();
    const next = hold(root, "resume", root);
    assert.equal("reason" in next && next.reason, "child-left-running");
  } finally {
    endGroup(pid, "SIGKILL");
    removeTempDir(root);
  }
});

test(
  "timeout ends a detached descendant of a check",
  { timeout: 20000 },
  async () => {
    const root = createTempDir("launch-check-");
    const file = join(root, "pid");
    const script =
      'const c=require("node:child_process").spawn("/bin/sleep",["20"],{detached:true,stdio:"ignore"});require("node:fs").writeFileSync("pid",String(c.pid));setTimeout(()=>{},20000)';
    try {
      const result = await runInGroup(
        [process.execPath, "-e", script],
        root,
        5000,
      );
      assert.ok("timedOut" in result && result.timedOut);
      const pid = Number(readFileSync(file, "utf8"));
      assert.ok(await waitFor(() => !isRunning(pid), 5000));
    } finally {
      if (existsSync(file))
        endGroup(Number(readFileSync(file, "utf8")), "SIGKILL");
      removeTempDir(root);
    }
  },
);

test("exit zero before the isolation handshake cannot certify a check", async () => {
  const result = await runInGroup(
    ["/bin/sh", "-c", "exit 0"],
    process.cwd(),
    5000,
    {
      development: {
        passed: Promise.resolve(true),
        prepared: (status) => assert.equal(status, "failed"),
        released: () => assert.fail("unexpected release"),
      },
    },
  );
  assert.ok("code" in result);
  assert.equal(result.code, null);
  assert.match(result.output, /Missing isolated verification/);
});

test("development failure after readiness ends preparation once and never starts isolation", async () => {
  const decision = Promise.withResolvers<boolean>();
  const events: string[] = [];
  const result = await runInGroup(
    ["/bin/sh", "-c", "printf '\\006'; read permit"],
    process.cwd(),
    5000,
    {
      development: {
        passed: decision.promise,
        prepared: (status) => {
          events.push(status);
          decision.resolve(false);
        },
        released: () => assert.fail("unexpected release"),
      },
    },
  );
  assert.deepEqual(events, ["passed"]);
  assert.ok("code" in result && result.code !== 0 && !result.timedOut);
});

interface SignalRow {
  action: WorktreeStep["action"];
  arrange: () => Fixture;
  claudes: number;
  signals: NodeJS.Signals[];
  keeps: (f: Fixture, before: string) => void;
}

const keepsLaunchFile = (f: Fixture, before: string): void =>
  assert.equal(launchFile(f), before);

const keepsImplementStart = (f: Fixture, before: string): void => {
  const earlier = JSON.parse(before);
  const after = storedLaunch(f);
  const args = readFileSync(join(f.logs, "hanging-args"), "utf8").split("\n");
  assert.equal(typeof after.implement.started_at, "string");
  assert.equal(after.attempts.length, 1);
  assert.ok(
    after.implement.dir.startsWith(
      dirname(launchPathOf(f)) + "/implementation-",
    ),
  );
  assert.deepEqual(after, {
    ...earlier,
    provider: "claude",
    attempts: after.attempts,
    implement: {
      dir: after.implement.dir,
      base: earlier.base,
      session_id: args[args.indexOf("--session-id") + 1],
      issue_digest: earlier.issue_digest,
      started_at: after.implement.started_at,
    },
  });
};

const SIGNAL_ROWS: SignalRow[] = [
  {
    action: "implement",
    arrange: prepared,
    claudes: 1,
    signals: ["SIGTERM", "SIGINT", "SIGHUP"],
    keeps: keepsImplementStart,
  },
  {
    action: "reread",
    arrange: () => agreedAfterChange(),
    claudes: 1,
    signals: ["SIGTERM"],
    keeps: keepsLaunchFile,
  },
  {
    action: "review",
    arrange: () => implemented(),
    claudes: 1,
    signals: ["SIGTERM"],
    keeps: keepsLaunchFile,
  },
  {
    action: "repair",
    arrange: rejected,
    claudes: 1,
    signals: ["SIGTERM"],
    keeps: keepsLaunchFile,
  },
  {
    action: "continue",
    arrange: unfinished,
    claudes: 1,
    signals: ["SIGTERM"],
    keeps: keepsLaunchFile,
  },
  {
    action: "run",
    arrange: prepared,
    claudes: 1,
    signals: ["SIGTERM"],
    keeps: (f) => assert.equal(pidsIn(f, "hanging-claude-pids").length, 1),
  },
];

test("an action ended by a signal while its claude waits ends every claude and its child, exits 143, prints nothing, and keeps its record", async (t) => {
  for (const { action, arrange, claudes, signals, keeps } of SIGNAL_ROWS)
    for (const signal of signals)
      await t.test(`${action} on ${signal}`, async () => {
        const f = arrange();
        const before = launchFile(f);
        const result = await signalWhileClaudeWaits(
          f,
          { action, worktree: worktreeOf(f) },
          signal,
          claudes,
        );
        assertEndedBySignal(result, claudes);
        keeps(f, before);
      });
});

test("a second hold by the same process preserves the active owner and children until release", async () => {
  const { root } = fixture();
  const first = hold(root, "implement", root);
  assert.ok("release" in first);
  const files = ["json", "children.json"].map((ext) =>
    join(root, "launch-holders", `${process.pid}.${ext}`),
  );
  const snapshot = () => files.map((file) => readFileSync(file, "utf8"));
  const child = deadPid();
  first.started(child, true);
  const before = snapshot();
  const second = hold(root, "review", root);
  assert.equal("reason" in second && second.reason, "busy");
  assert.deepEqual(snapshot(), before);
  first.release();
  const next = hold(root, "review", root);
  assert.ok("release" in next);
  const later = snapshot();
  const stale = {
    release: first.release,
    started: () => first.started(child, true),
    ended: first.ended,
  };
  await fc.assert(
    fc.property(
      fc.array(fc.constantFrom("release", "started", "ended")),
      (actions) => {
        for (const action of actions) {
          stale[action]();
          assert.deepEqual(snapshot(), later);
        }
      },
    ),
    { seed: 506, numRuns: 100 },
  );
  next.release();
  for (const notify of Object.values(stale)) {
    notify();
    assert.ok(files.every((file) => !existsSync(file)));
  }
});

const deadPid = (): number => spawnSync("true").pid as number;

const unreadableDetail = (file: string, worktree: string): string =>
  `The record ${file} of a launch.ts working on ${worktree} cannot be read. Confirm with \`ps -axo pid,pgid,command\`, run outside any sandbox, that no launch.ts and no claude it started is running on ${worktree}. Then delete ${file} and call again.`;

test("after launch.ts is killed and then its claude process alone ends while the child in its group runs, an action stops with child-left-running", async () => {
  const f = prepared();
  await using waiting = await implementWaiting(f);
  await waiting.stop("SIGKILL");
  const [claude] = pidsIn(f, "hanging-claude-pids");
  process.kill(claude, "SIGKILL");
  assert.ok(await waitFor(() => !isRunning(claude), 5_000));
  assert.ok(groupRunning(claude));
  assertStopped(agree(f), "child-left-running");
});

test("a record of an ended process, with no children record or an empty one, lets the action return its result and is removed", () => {
  for (const children of [null, []]) {
    const f = prepared();
    const pid = deadPid();
    mkdirSync(holdersOf(f), { recursive: true });
    writeFileSync(
      holderFile(f, pid),
      JSON.stringify({
        pid,
        action: "implement",
        at: "2026-11-21T00:00:00.000Z",
      }),
    );
    if (children !== null)
      writeFileSync(holderFile(f, pid, ".children"), JSON.stringify(children));
    assert.equal(assertSucceeded(agree(f)).action, "agree");
    assert.deepEqual(recordFilesOf(f), [], String(children));
  }
});

test("with a killed launch.ts's record and a record of a running process, the action stops with busy naming the running one", async () => {
  const f = prepared();
  await using waiting = await implementWaiting(f);
  await waiting.stop("SIGKILL");
  try {
    writeFileSync(
      holderFile(f, process.pid),
      JSON.stringify({
        pid: process.pid,
        action: "review",
        at: new Date().toISOString(),
      }),
    );
    const out = assertStopped(agree(f), "busy");
    assert.equal((out.holder as Record<string, unknown>).pid, process.pid);
  } finally {
    rmSync(holderFile(f, process.pid), { force: true });
  }
});

test("a record of an ended process that is not JSON, names another pid, or lacks action stops the action with holder-unreadable naming that file, which is kept", () => {
  const contents = (pid: number): string[] => [
    "not json",
    JSON.stringify({
      pid: pid + 1,
      action: "implement",
      at: "2026-11-21T00:00:00.000Z",
    }),
    JSON.stringify({ pid, at: "2026-11-21T00:00:00.000Z" }),
  ];
  for (const index of [0, 1, 2]) {
    const f = prepared();
    const pid = deadPid();
    mkdirSync(holdersOf(f), { recursive: true });
    const file = holderFile(f, pid);
    writeFileSync(file, contents(pid)[index]);
    const out = assertStopped(agree(f), "holder-unreadable");
    assert.equal(
      out.detail,
      unreadableDetail(file, worktreeOf(f)),
      String(index),
    );
    assert.deepEqual(out.holder, { file }, String(index));
    assert.ok(existsSync(file), String(index));
  }
});

test("a children record of an ended process that is not an array stops the action with holder-unreadable naming the children file", () => {
  const f = prepared();
  const pid = deadPid();
  mkdirSync(holdersOf(f), { recursive: true });
  writeFileSync(
    holderFile(f, pid),
    JSON.stringify({
      pid,
      action: "implement",
      at: "2026-11-21T00:00:00.000Z",
    }),
  );
  writeFileSync(holderFile(f, pid, ".children"), JSON.stringify({ pid }));
  const out = assertStopped(agree(f), "holder-unreadable");
  assert.deepEqual(out.holder, { file: holderFile(f, pid, ".children") });
});

test("files in launch-holders whose names are not records are neither read nor removed, and the action returns its result", () => {
  const f = prepared();
  mkdirSync(holdersOf(f), { recursive: true });
  for (const name of ["notes.txt", "1.json.tmp"])
    writeFileSync(join(holdersOf(f), name), "not json");
  assertSucceeded(agree(f));
  for (const name of ["notes.txt", "1.json.tmp"])
    assert.ok(existsSync(join(holdersOf(f), name)), name);
});

test("a file named launch-holders that is not a directory stops the action with holder-write-failed and no holder, starting no claude and keeping launch.json", () => {
  const f = prepared();
  writeFileSync(holdersOf(f), "not a directory");
  fakeImplementer(f, [FINISHED]);
  const text = launchFile(f);
  const out = assertStopped(implementAt(f), "holder-write-failed");
  assert.ok(
    String(out.detail).startsWith(
      `launch.ts could not write its record under ${holdersOf(f)}: `,
    ),
    String(out.detail),
  );
  assert.ok(!("holder" in out));
  assert.deepEqual(implementCalls(f), []);
  assert.equal(launchFile(f), text);
});

test("an interrupted launch write keeps the previous record and an open reader sees a complete snapshot", () => {
  const f = prepared();
  const path = launchPathOf(f);
  const before = launchFile(f);
  const module = new URL("../../scripts/launch/state.ts", import.meta.url).href;
  const code = `import { writeLaunch } from ${JSON.stringify(module)}; writeLaunch(process.argv[1], { text: "a".repeat(1024 * 1024) })`;
  const failed = spawnSync("/bin/sh", [
    "-c",
    'ulimit -c 0 && ulimit -f 8 && exec "$@"',
    "limit",
    process.execPath,
    "-e",
    code,
    path,
  ]);
  if (failed.signal) assert.equal(failed.signal, "SIGXFSZ");
  else {
    assert.equal(failed.status, 1);
    assert.match(failed.stderr.toString(), /EFBIG/);
  }
  assert.equal(launchFile(f), before);
  const reader = openSync(path, "r");
  try {
    writeLaunch(path, { ...JSON.parse(before), no_publish: true });
    assert.equal(readFileSync(reader, "utf8"), before);
    assert.equal(storedLaunch(f).no_publish, true);
  } finally {
    closeSync(reader);
  }
});
