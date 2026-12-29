import type { WorktreeStep } from "../fixtures/_launch-step.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import test from "node:test";
import * as fc from "fast-check";
import { hold } from "../../scripts/launch-lock.ts";
import { writeLaunch } from "../../scripts/launch-state.ts";
import {
  implementAndFinalize,
  assertSucceeded,
  checkedPackage,
  commitToBase,
  fakeClaude,
  SESSION_CHANGE,
  SESSION_REPLY,
  git,
  fixture,
  run,
  prepare,
  outputOf,
  assertStopped,
  worktreeOf,
  fakeReviewer,
  SELF_REQUIRED,
  SELF_OPTIONAL,
  NO_PROOF,
  SCOPE_LINE,
  rejected,
  EARLIER_KEYS,
  judging,
  allStates,
  BOTH_OPEN,
  reviewOut,
  lastReview,
  REQUIRED_FIELDS,
  prepared,
  pidsIn,
  isRunning,
  waitFor,
  launchFile,
  launchPathOf,
  agree,
  FINISHED,
  fakeImplementer,
  implementCalls,
  implementAt,
  holdersOf,
  recordFilesOf,
  holderFile,
  groupRunning,
  HELD_CALLS,
  implementWaiting,
  type Fixture,
  implemented,
  agreedAfterChange,
  unfinished,
  signalWhileClaudeWaits,
  assertEndedBySignal,
  useLaunchFixture,
  storedLaunch,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

test("inspect reads all rounds and both replies without changing the record", () => {
  const f = prepared();
  const worktree = worktreeOf(f);
  const inspect = () => {
    const { summary } = assertSucceeded(
      run(f, ["resume", worktree, "--inspect", "local"]),
    );
    return summary as Record<string, unknown>;
  };
  const empty = inspect();
  assert.equal(empty.repository, "owner/repo");
  assert.equal(empty.issue, 42);
  assert.equal(empty.worktree, worktree);
  assert.equal(empty.head, git(worktree, "rev-parse", "HEAD"));
  assert.equal(empty.last_publication, null);
  assert.deepEqual(empty.verified, { self: null, independent: null });
  assert.equal(empty.latest_reply, null);
  assert.equal(empty.reviews, null);
  assert.equal(empty.recorded_runs, null);
  assert.equal(empty.unresolved, null);
  assert.equal(empty.last_check, null);
  assert.equal(empty.last_capture, null);
  const record = {
    ...storedLaunch(f),
    implement: { reply: "first", at: "2026-01-01" },
    repairs: [
      { reply: "fix", at: "2026-01-02" },
      { reply: "", at: "2026-01-05" },
    ],
    rereads: [{ reply: "latest", at: "2026-01-04" }],
    continues: [{ reply: "continued", at: "2026-01-03" }],
    checks: [
      { log_tail: "old" },
      { outcome: "failed", action: "implement", log_tail: "test failed" },
    ],
    captures: [{ log_tail: "old" }, { log_tail: "capture failed" }],
    publication: { commit: "a".repeat(40), number: 9 },
    reviews: [
      { round: 1, self: { verified: "old" } },
      { round: 2, independent: { verified: "checked" } },
    ],
  };
  const before = JSON.stringify(record);
  writeFileSync(launchPathOf(f), before);
  const summary = inspect();
  assert.equal(summary.head, git(worktree, "rev-parse", "HEAD"));
  assert.equal(summary.base, record.base);
  assert.deepEqual(summary.last_publication, record.publication);
  assert.deepEqual(summary.verified, { self: null, independent: "checked" });
  assert.deepEqual(summary.reviews, record.reviews);
  assert.deepEqual(
    [
      ...new Set(
        (summary.review_gaps as { round: number }[]).map(({ round }) => round),
      ),
    ],
    [1, 2],
  );
  assert.deepEqual(summary.last_check, record.checks[1]);
  assert.deepEqual(summary.last_capture, record.captures[1]);
  assert.equal(summary.implement_reply, "first");
  assert.equal(summary.latest_reply, "latest");
  assert.equal(launchFile(f), before);
  writeFileSync(launchPathOf(f), "{");
  assertStopped(run(f, { action: "inspect", worktree }), "not-prepared");
});

test("inspect only accepts a check on the reviewed tree", () => {
  const f = fixture();
  commitToBase(f, {
    ...checkedPackage("echo checked"),
    ".gitignore": "node_modules\n",
  });
  assertSucceeded(prepare(f));
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAndFinalize(f));
  const initial = storedLaunch(f);
  const tree = git(worktreeOf(f), "rev-parse", "HEAD^{tree}");
  const installed = "b".repeat(40);
  const [check] = initial.checks;
  const capture = { tree, installed, outcome: "passed" };
  const inspect = (
    reviewed: string | null,
    checks: object[],
    captures: object[] = [],
  ) => {
    const reviews = [{ tree: reviewed, required: [], round: 1 }];
    writeFileSync(
      launchPathOf(f),
      JSON.stringify({ ...initial, checks, captures, reviews }),
    );
    return outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) }))
      .review_check;
  };
  assert.equal(inspect(tree, [check]), "passed");
  assert.equal(
    inspect(tree, [{ tree, outcome: "passed", exit_code: 0 }]),
    null,
  );
  assert.equal(inspect(installed, [check], [capture]), null);
  assert.equal(inspect(installed, [check]), null);
  assert.equal(
    inspect(installed, [check], [{ ...capture, tree: installed }]),
    null,
  );
  assert.equal(
    inspect(installed, [check], [{ ...capture, outcome: "failed" }]),
    null,
  );
  assert.equal(
    inspect(tree, [check, { tree, action: "repair", outcome: "failed" }]),
    null,
  );
  assert.equal(inspect(null, [{ ...check, tree: null }]), null);
  assert.equal(inspect(tree, []), null);
});

test("inspect retains each unproven finding and marks the disputed resolution pending", () => {
  const f = rejected();
  fakeReviewer(f, {
    self: {
      reply: judging(
        "self-2",
        { "1-self-1": "open", "1-independent-1": "withdrawn" },
        [SELF_OPTIONAL],
      ),
    },
    independent: { reply: judging("ind-2", allStates("fixed")) },
  });
  reviewOut(f);
  const before = launchFile(f);
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(summary.review_gaps, []);
  assert.deepEqual(
    (summary.unresolved as Record<string, unknown>[]).map(
      ({ key, kind, problem }) => [key, kind, problem],
    ),
    [
      ["1-self-1", "pending", "p1"],
      ["1-self-2", "unproven", "p2"],
      ["2-self-1", "unproven", "p2"],
    ],
  );
  assert.equal(launchFile(f), before);
});

test("inspect joins later panel observations to a still required finding by key", () => {
  const f = rejected();
  fakeReviewer(f, BOTH_OPEN);
  reviewOut(f);
  const { reviews } = storedLaunch(f);
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  const item = (summary.unresolved as Record<string, unknown>[]).find(
    (x) => x.key === "1-self-1",
  );
  assert.equal(item?.kind, "required");
  assert.deepEqual(
    item?.observations,
    reviews.map(({ round, tree, panel }: Record<string, unknown>) => {
      const reports = (
        panel as { stages: { cases: { key: string; check: unknown }[] }[] }
      ).stages.at(-1)!.cases;
      return {
        round,
        tree,
        treatment: reports.find((x) => x.key === "1-self-1")!.check,
      };
    }),
  );
  assert.deepEqual(item?.proof, reviews[0].self.findings[0].proof);
});

test("inspect reports a missing panel without reconstructing judgments or clearing earlier findings", () => {
  const f = rejected();
  fakeReviewer(f, BOTH_OPEN);
  reviewOut(f);
  const stored = storedLaunch(f);
  const last = stored.reviews[1];
  delete last.panel;
  delete last.panel_seal;
  last.required = [];
  last.verdict = "accepted";
  writeFileSync(launchPathOf(f), JSON.stringify(stored));
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(summary.review_gaps, [{ round: 2, field: "panel" }]);
  assert.deepEqual(
    (summary.unresolved as Record<string, unknown>[]).map((x) => x.key),
    ["1-self-1", "1-self-2", "1-independent-1"],
  );
});

test("a call the script cannot read prints the usage and nothing on stdout, and exits 2", () => {
  const f = fixture();
  const w = worktreeOf(f);
  const calls = [
    [],
    ["start"],
    ["start", "x"],
    ["start", "42", "--repo", ""],
    ["publish", "42", "--repo", w],
    ["resume"],
    ["resume", "relative"],
    ["resume", w, "--worktree", w],
    ["resume", w, "--publish", "a".repeat(63)],
    ["resume", w, "--verify", "x"],
    ["resume", w, "--ready", "a".repeat(64)],
    ["resume", w, "--inspect", "unknown"],
    ["resume", w, "--allow-publish"],
    ["resume", w, "--agree", "a".repeat(64), "--description", "custom-name"],
  ];
  for (const args of calls) {
    const result = run(f, args);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.match(result.stderr, /^usage: /, args.join(" "));
  }
  assert.ok(!existsSync(worktreeOf(f)));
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
  assert.equal(after.parallel_runs.length, 1);
  assert.ok(
    after.implement.dir.startsWith(
      dirname(launchPathOf(f)) + "/implementation-",
    ),
  );
  assert.deepEqual(after, {
    ...earlier,
    provider: "claude",
    parallel_runs: after.parallel_runs,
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
    claudes: 2,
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

test("agreed repair preserves the key and reason of the only reviewer who reopened it", () => {
  const f = rejected();
  fakeReviewer(f, {
    self: { reply: judging("self-2", allStates("fixed")) },
    independent: {
      reply: judging("ind-2", {
        "1-self-1": "open",
        "1-independent-1": "fixed",
      }),
    },
  });
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({
      initial: {
        self: {
          priority: "required",
          support: "agreement",
          missing: [],
          question: "",
        },
      },
    }),
  );
  const out = reviewOut(f);
  const expected = [
    {
      key: "1-self-1",
      side: "self",
      location: "a.ts:1",
      condition: "c1",
      problem: "p1",
      action: "a1",
      reopened: [{ side: "independent", reason: "ind-2 saw 1-self-1 open" }],
      basis: "quoted",
      quote: SCOPE_LINE,
      proof: NO_PROOF,
      current: null,
      base: null,
    },
  ];
  assert.deepEqual(out.required, expected);
  assert.deepEqual(Object.keys(out.required[0]), REQUIRED_FIELDS);
  assert.equal(out.verdict, "rejected");
  const record = lastReview(f) as {
    verdict: string;
    required: unknown[];
    self: { previous: unknown[] };
    independent: { previous: unknown[] };
  };
  assert.deepEqual(record.required, expected);
  assert.equal(record.verdict, "rejected");
  assert.deepEqual(
    record.self.previous,
    (
      judging("self-2", allStates("fixed")).structured_output as {
        previous: unknown[];
      }
    ).previous,
  );
  assert.deepEqual(
    out.reviews.independent.previous,
    record.independent.previous,
  );
  assert.equal(record.independent.previous.length, 2);
});

test("an earlier finding that both reviews judge open lists self then independent in reopened", () => {
  const f = rejected();
  fakeReviewer(f, BOTH_OPEN);
  const out = reviewOut(f);
  assert.deepEqual(
    out.required.map((entry) => entry.key),
    EARLIER_KEYS,
  );
  assert.deepEqual(out.required[0].reopened, [
    { side: "self", reason: "self-2 saw 1-self-1 open" },
    { side: "independent", reason: "ind-2 saw 1-self-1 open" },
  ]);
});

test("an earlier finding judged withdrawn does not stay required", () => {
  const f = rejected();
  fakeReviewer(f, {
    self: {
      reply: judging("self-2", {
        "1-self-1": "withdrawn",
        "1-independent-1": "fixed",
      }),
    },
    independent: {
      reply: judging("ind-2", {
        "1-self-1": "withdrawn",
        "1-independent-1": "fixed",
      }),
    },
  });
  const out = reviewOut(f);
  assert.deepEqual(out.required, []);
  assert.equal(out.verdict, "accepted");
});

test("in round 2 the earlier finding still open comes before the new required finding 2-self-2, keyed by its position after an optional finding", () => {
  const f = rejected();
  fakeReviewer(f, {
    self: {
      reply: judging(
        "self-2",
        { "1-self-1": "fixed", "1-independent-1": "open" },
        [SELF_OPTIONAL, { ...SELF_REQUIRED, condition: "c9" }],
      ),
    },
    independent: {
      reply: judging("ind-2", {
        "1-self-1": "fixed",
        "1-independent-1": "open",
      }),
    },
  });
  const out = reviewOut(f);
  assert.deepEqual(
    out.required.map((entry) => entry.key),
    ["1-independent-1", "2-self-2"],
  );
  assert.deepEqual(out.required[1], {
    key: "2-self-2",
    side: "self",
    location: "a.ts:1",
    condition: "c9",
    problem: "p1",
    action: "a1",
    reopened: [],
    basis: "quoted",
    quote: SCOPE_LINE,
    proof: NO_PROOF,
    current: null,
    base: null,
  });
});

test("invalid recovery choices cannot reset a session", () => {
  const f = prepared();
  const w = worktreeOf(f);
  const calls = [
    ["resume", w, "--recover", "fresh", "--recover", "fresh"],
    ["resume", w, "--fresh"],
    ["resume", w, "--recover", "__proto__"],
    ["resume", w, "--recover", "fresh", "--agree", "a".repeat(64)],
  ];
  fakeImplementer(f, []);
  for (const args of calls) {
    const result = run(f, args);
    assert.equal(result.status, 2, args.join(" "));
    assert.equal(result.stdout, "", args.join(" "));
    assert.match(result.stderr, /^usage: /, args.join(" "));
  }
  assert.deepEqual(implementCalls(f), []);
  assert.ok(run(f, []).stderr.includes("--recover "));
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

test("an action on a repo with no record directory stops with not-prepared and creates no directory", () => {
  const f = fixture();
  const gateDir = git(
    f.repo,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "agent-gate",
  );
  for (const action of HELD_CALLS) {
    if (action === "run") continue;
    assertStopped(run(f, { action, worktree: f.repo }), "not-prepared");
  }
  assert.ok(!existsSync(gateDir));
});

test("an interrupted launch write keeps the previous record and an open reader sees a complete snapshot", () => {
  const f = prepared();
  const path = launchPathOf(f);
  const before = launchFile(f);
  const module = new URL("../../scripts/launch-state.ts", import.meta.url).href;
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
