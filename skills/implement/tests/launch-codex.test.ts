/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import * as fc from "fast-check";
import { recordUsage, reviewTotalReader, usageOf } from "../scripts/usage.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  agreedAfterChange,
  assertStopped,
  type Fixture,
  type StepOutput,
  type ReviewOutput,
  testProviderHolders,
  implementRecordOf,
  launchPathOf,
  launchRecord,
  rewriteLaunch,
  assertSucceeded,
  outputOf,
  prepared,
  callCount,
  findingsOf,
  implementAt,
  killPids,
  pidsIn,
  type ProviderCall,
  providerCalls,
  fakeProvider,
  refusing,
  sumOf,
  type Usage,
  run,
  spawnLaunch,
  waitFor,
  worktreeOf,
  reused,
  useLaunchFixture,
  USAGE,
  answeringClaude,
  SELF_REQUIRED,
} from "./_launch-fixture.ts";

import {
  checkImplementationExit,
  isAlive,
  skipIfPsUnavailable,
  spawnGrandchild,
} from "./_session-fixture.ts";

useLaunchFixture();

interface CodexTurn {
  output?: number | null;
  grandchild?: boolean;
  thread?: string;
  message?: string | Record<string, unknown>;
  change?: boolean;
  errorItem?: boolean;
  noTurn?: boolean;
  hang?: boolean;
  breakLaunch?: string;
  exit?: number;
  stderr?: string;
}

type CodexRole = "implement" | "resume" | "self" | "independent" | "again";

type CodexPlan = Partial<Record<CodexRole, CodexTurn[]>>;

function fakeCodex(f: Fixture, plan: CodexPlan): void {
  fakeProvider(
    f,
    "codex",
    plan,
    `
const stdin = fs.readFileSync(0, "utf8");
const schema = args.includes("--output-schema");
const phase = process.env.TACK_LAUNCH_ROLE;
const role = ["self", "independent", "again"].includes(phase) ? phase : args[1] === "resume" ? "resume" : "implement";
if (schema && !["evaluation", "evaluation-retry"].includes(phase)) fs.copyFileSync(args[args.indexOf("--output-schema") + 1], logs + "/codex-schema-" + role + ".json");
`,
    `
const parent = args[1] === "fork" || args[1] === "resume" ? args[2] : null;
const thread = args[1] === "resume" ? args[2] : turn.thread;
const { own, total } = usageFor(parent, turn.thread && thread);
fs.appendFileSync(log, role + " " + JSON.stringify({ args, stdin, env: { CODEX_THREAD_ID: process.env.CODEX_THREAD_ID ?? null }, n, own, total }) + "\\n");
if (turn.grandchild) { ${spawnGrandchild(join(f.logs, "grandchild"))} }
startTurn(turn.thread && { type: "thread.started", thread_id: turn.thread });
say({ type: "turn.started" });
if (turn.errorItem) say({ type: "item.completed", item: { id: "item_0", type: "error", message: "unknown config key" } });
if (turn.change) fs.appendFileSync("CHANGE.md", role + " " + index + "\\n");
if (turn.message !== undefined) {
  say({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: "an earlier message" } });
  say({ type: "item.completed", item: { id: "item_2", type: "agent_message", text: typeof turn.message === "string" ? turn.message : JSON.stringify(turn.message) } });
}
if (!turn.noTurn) say({ type: "turn.completed", usage: { ...total, output_tokens: turn.output === undefined ? total.output_tokens : turn.output } });
`,
  );
}

interface CodexCall extends ProviderCall {
  stdin: string;
}

const codexCalls = (f: Fixture): CodexCall[] => providerCalls(f, "codex");
const hangingPids = (f: Fixture) => pidsIn(f, "codex-hanging");

const IMPLEMENTED: CodexTurn = {
  thread: "t-impl",
  change: true,
  message: "implemented the change",
};

const codexImplemented = reused("codexImplemented", (): Fixture => {
  const f = prepared();
  refusing(f, "claude");
  fakeCodex(f, { implement: [IMPLEMENTED] });
  const result = implementAt(f, { provider: "codex" });
  assert.equal(result.status, 0, result.stdout);
  rmSync(join(f.logs, "codex-calls"));
  return f;
});

test("implement starts codex when CODEX_THREAD_ID is set and no --provider is given, and claude when it is not set", () => {
  const withThread = prepared();
  refusing(withThread, "claude");
  fakeCodex(withThread, { implement: [IMPLEMENTED] });
  const started = implementAt(
    withThread,
    {},
    { CODEX_THREAD_ID: "parent-thread" },
  );
  assert.equal(started.status, 0, started.stdout);
  assert.deepEqual(
    codexCalls(withThread).map(({ role }) => role),
    ["implement"],
  );
  assert.equal(callCount(withThread, "claude"), 0);
  assert.equal(launchRecord(worktreeOf(withThread)).provider, "codex");

  const without = prepared();
  answeringClaude(without);
  fakeCodex(without, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(without).status, 0);
  assert.equal(callCount(without, "claude"), 1);
  assert.deepEqual(codexCalls(without), []);
  assert.equal(launchRecord(worktreeOf(without)).provider, "claude");
});

test("--provider overrides CODEX_THREAD_ID in both directions", () => {
  const toClaude = prepared();
  answeringClaude(toClaude);
  fakeCodex(toClaude, { implement: [IMPLEMENTED] });
  assert.equal(
    implementAt(
      toClaude,
      { provider: "claude" },
      { CODEX_THREAD_ID: "parent-thread" },
    ).status,
    0,
  );
  assert.equal(callCount(toClaude, "claude"), 1);
  assert.deepEqual(codexCalls(toClaude), []);

  const toCodex = prepared();
  refusing(toCodex, "claude");
  fakeCodex(toCodex, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(toCodex, { provider: "codex" }).status, 0);
  assert.equal(callCount(toCodex, "claude"), 0);
  assert.deepEqual(
    codexCalls(toCodex).map(({ role }) => role),
    ["implement"],
  );
});

test("a --provider value other than claude, codex, or agy prints the usage and exits 2 during recovery", () => {
  const f = prepared();
  for (const action of ["fresh", "review", "repair", "continue"]) {
    const result = run(f, [
      "resume",
      worktreeOf(f),
      "--recover",
      action,
      "--provider",
      "gpt",
    ]);
    assert.equal(result.status, 2, action);
    assert.equal(result.stdout, "", action);
    assert.match(result.stderr, /^usage: /, action);
  }
});

test("codex saves report fields separately and shows the work summary", () => {
  const f = prepared();
  const report = {
    outside: "実装済み",
    cannot_reach: "なし",
    better_approach: "別案",
  };
  fakeCodex(f, { implement: [{ ...IMPLEMENTED, message: report }] });
  const result = implementAt(f, { provider: "codex" });
  assert.equal(result.status, 0, result.stdout);
  assert.equal(JSON.parse(result.stdout).result, report.outside);
  assert.equal(implementRecordOf(f).reply, report.outside);
  assert.deepEqual(implementRecordOf(f).report, report);
});

test("implement records thread_id as implement.session_id, its provider, and the last agent_message as the reply", () => {
  const f = codexImplemented();
  const stored = launchRecord(worktreeOf(f));
  assert.equal(stored.provider, "codex");
  assert.equal(implementRecordOf(f).session_id, "t-impl");
  assert.equal(implementRecordOf(f).reply, "implemented the change");
});

test("an implement whose codex run holds an error item and exits 0 succeeds", () => {
  const f = prepared();
  fakeCodex(f, { implement: [{ ...IMPLEMENTED, errorItem: true }] });
  const out = assertSucceeded(implementAt(f, { provider: "codex" }));
  assert.equal(out.ok, true);
  assert.equal(out.session_id, "t-impl");
  assert.deepEqual(out.usage, USAGE);
  assert.ok(!("cost_usd" in out));
  assert.equal(typeof out.duration_ms, "number");
});

test("a codex run that exits 0 without turn.completed, or exits non-zero, stops with child-failed naming codex exec", () => {
  for (const turn of [
    { ...IMPLEMENTED, noTurn: true },
    { ...IMPLEMENTED, exit: 3 },
  ]) {
    const f = prepared();
    fakeCodex(f, { implement: [turn] });
    const out = assertStopped(
      implementAt(f, { provider: "codex" }),
      "child-failed",
    );
    assert.match(String(out.detail), /codex exec/, JSON.stringify(turn));
  }
});

test("after codex is stopped before thread.started, the next implement starts a new session", () => {
  const f = prepared();
  fakeCodex(f, { implement: [{ exit: 3 }, IMPLEMENTED] });
  assertStopped(implementAt(f, { provider: "codex" }), "child-failed");
  assert.ok(!("session_id" in implementRecordOf(f)));
  assert.equal(implementAt(f).status, 0);
  assert.deepEqual(
    codexCalls(f).map(({ role }) => role),
    ["implement", "implement"],
  );
});

for (const grandchild of [false, true]) {
  const name =
    "after launch.ts is ended by SIGTERM while codex runs past thread.started, launch.json holds the thread id and the next implement resumes it";
  test(
    grandchild ? `${name} and its detached grandchild ends` : name,
    { timeout: 60_000 },
    async (context) => {
      if (grandchild && skipIfPsUnavailable(context)) return;
      const f = prepared();
      fakeCodex(f, {
        implement: [{ thread: "t-held", hang: true, grandchild }],
        resume: [{ thread: "t-held", change: true, message: "resumed" }],
      });
      await checkImplementationExit(
        f,
        "codex",
        grandchild ? join(f.logs, "grandchild") : undefined,
        { interruptAfter: "t-held" },
      );
      assert.equal(implementRecordOf(f).session_id, "t-held");
      const result = implementAt(f);
      assert.equal(result.status, 0, result.stdout);
      assert.equal(outputOf(result).resumed, true);
      const resumed = codexCalls(f).filter(({ role }) => role === "resume");
      assert.equal(resumed.length, 1);
      assert.deepEqual(resumed[0].args.slice(0, 3), [
        "exec",
        "resume",
        "t-held",
      ]);
      assert.notDeepEqual(resumed[0].total, resumed[0].own);
      assert.deepEqual(outputOf(result).usage, resumed[0].total);
      assert.deepEqual(implementRecordOf(f).usage, resumed[0].total);
    },
  );
}

test("after a resume that ends with no rollout found for thread id, implement starts a new codex session", () => {
  const f = prepared();
  fakeCodex(f, {
    implement: [
      { thread: "t-gone", exit: 3 },
      { thread: "t-new", change: true, message: "started again" },
    ],
    resume: [
      { exit: 1, stderr: "Error: no rollout found for thread id t-gone\n" },
    ],
  });
  assertStopped(implementAt(f, { provider: "codex" }), "child-failed");
  assert.equal(implementRecordOf(f).session_id, "t-gone");
  const result = implementAt(f);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(
    codexCalls(f).map(({ role }) => role),
    ["implement", "resume", "implement"],
  );
  assert.equal(codexCalls(f)[1].args[2], "t-gone");
  assert.equal(implementRecordOf(f).session_id, "t-new");
  assert.equal(launchRecord(worktreeOf(f)).provider, "codex");
});

test("review reads findings from the last agent_message JSON, and asks a review whose message has no such shape once more with codex exec resume <its id>", () => {
  const f = codexImplemented();
  fakeCodex(f, {
    self: [{ thread: "t-self", message: "prose, not JSON" }],
    again: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", message: findingsOf([SELF_REQUIRED]) }],
  });
  const out = assertSucceeded(
    run(f, { action: "review", worktree: worktreeOf(f) }),
  ) as ReviewOutput;
  assert.equal(out.verdict, "rejected");
  assert.deepEqual(
    out.required.map(({ key }) => key),
    ["1-independent-1"],
  );
  const calls = codexCalls(f);
  const self = calls.find(({ role }) => role === "self");
  const again = calls.filter(({ role }) => role === "again");
  const independent = calls.find(({ role }) => role === "independent");
  assert.ok(self && independent);
  const twice = sumOf([self.own, again[0].own]);
  assert.deepEqual(out.reviews.self.usage, twice);
  assert.deepEqual(out.reviews.independent.usage, independent.own);
  assert.ok(!("thread_usage" in out.reviews.self));
  const stored = storedOf(f);
  const recorded = stored.reviews.at(-1)!;
  assert.deepEqual(recorded.self.usage, twice);
  assert.deepEqual(stored.thread_usage["t-self"], again[0].total);
  assert.deepEqual(recorded.independent.usage, independent.own);
  assert.deepEqual(stored.thread_usage["t-ind"], independent.total);
  assert.ok(!("cost_usd" in out.reviews.self));
  assert.deepEqual(self?.args.slice(0, 3), ["exec", "fork", "t-impl"]);
  assert.equal(again.length, 1);
  assert.deepEqual(again[0].args.slice(0, 3), ["exec", "resume", "t-self"]);
  assert.ok(again[0].args.includes("--output-schema"));
});

test("codex gets a review schema whose findings carry quote and proof and no required, and neither review in the output or the record has a verdict", () => {
  const f = codexImplemented();
  fakeCodex(f, {
    self: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", message: findingsOf([SELF_REQUIRED]) }],
  });
  const result = run(f, { action: "review", worktree: worktreeOf(f) });
  assert.equal(result.status, 0, result.stdout);
  for (const role of ["self", "independent"]) {
    const schema = JSON.parse(
      readFileSync(join(f.logs, `codex-schema-${role}.json`), "utf8"),
    );
    const finding = schema.properties.findings.items;
    assert.deepEqual(
      Object.keys(finding.properties).sort(),
      [
        "action",
        "condition",
        "evidence",
        "location",
        "problem",
        "proof",
        "quote",
      ],
      role,
    );
    assert.deepEqual(
      finding.properties.proof.properties.kind.enum,
      ["none", "test", "ast-grep"],
      role,
    );
    assert.ok(!finding.required.includes("required"), role);
  }
  const out = outputOf(result) as {
    reviews: Record<string, Record<string, unknown>>;
  };
  const stored = storedOf(f);
  for (const side of ["self", "independent"]) {
    assert.ok(!Object.hasOwn(out.reviews[side], "verdict"), side);
    assert.ok(!Object.hasOwn(stored.reviews[0][side], "verdict"), side);
  }
});

test("run on a worktree implemented with codex keeps using codex without a flag or CODEX_THREAD_ID, reads previous from the second review, and returns provider, usage, and a 0 cost_usd", () => {
  const f = codexImplemented();
  refusing(f, "claude");
  const previous = (state: string) => [
    { key: "1-independent-1", state, reason: `seen ${state}` },
  ];
  fakeCodex(f, {
    self: [
      { thread: "t-self-1", message: findingsOf([]) },
      {
        thread: "t-self-2",
        message: findingsOf([], { previous: previous("fixed") }),
      },
    ],
    independent: [
      { thread: "t-ind-1", message: findingsOf([SELF_REQUIRED]) },
      {
        thread: "t-ind-2",
        message: findingsOf([], { previous: previous("fixed") }),
      },
    ],
    resume: [{ thread: "t-impl", change: true, message: "repaired" }],
  });
  const out = assertSucceeded(
    run(f, { action: "run", worktree: worktreeOf(f) }),
  ) as StepOutput;
  assert.equal(callCount(f, "claude"), 0);
  assert.deepEqual(
    out.steps.map(({ action }) => action),
    ["review", "repair", "review"],
  );
  assert.equal(out.verdict, "accepted");
  assert.equal(out.provider, "codex");
  assert.equal(out.cost_usd, 0);
  const calls = codexCalls(f);
  assert.deepEqual(out.usage, sumOf(calls.map(({ own }) => own)));
  for (const step of out.steps) {
    assert.ok(!("cost_usd" in step), JSON.stringify(step));
    assert.equal(typeof step.usage, "object", JSON.stringify(step));
  }
  const repairCall = calls.find(({ role }) => role === "resume");
  assert.ok(repairCall);
  assert.deepEqual(repairCall.args.slice(0, 3), ["exec", "resume", "t-impl"]);
  assert.deepEqual(out.steps[1].usage, repairCall.own);
  const stored = storedOf(f);
  assert.equal(stored.provider, "codex");
  const lastReview = stored.reviews.at(-1)!;
  const lastOf = (role: string) =>
    calls.findLast((call) => call.role === role)!;
  assert.deepEqual(
    stored.thread_usage["t-impl"],
    sumOf([USAGE, repairCall.own]),
  );
  assert.deepEqual(stored.thread_usage["t-self-2"], lastOf("self").total);
  assert.deepEqual(stored.thread_usage["t-ind-2"], lastOf("independent").total);
  for (const [label, record, usage] of [
    ["implement", stored.implement, USAGE],
    ["self", lastReview.self, lastOf("self").own],
    ["independent", lastReview.independent, lastOf("independent").own],
    ["repair", stored.repairs.at(-1)!, repairCall.own],
  ] as const) {
    assert.deepEqual(record.usage, usage, label);
    assert.ok(!("thread_usage" in record), label);
    assert.ok(!("cost_usd" in record), label);
  }
});

test("a codex run that implements, reviews, repairs, and reviews again totals exactly the own usage of every codex call", () => {
  const f = prepared();
  refusing(f, "claude");
  const previous = [
    { key: "1-independent-1", state: "fixed", reason: "seen fixed" },
  ];
  fakeCodex(f, {
    implement: [IMPLEMENTED],
    self: [
      { thread: "t-self-1", message: findingsOf([]) },
      { thread: "t-self-2", message: findingsOf([], { previous }) },
    ],
    independent: [
      { thread: "t-ind-1", message: findingsOf([SELF_REQUIRED]) },
      { thread: "t-ind-2", message: findingsOf([], { previous }) },
    ],
    resume: [{ thread: "t-impl", change: true, message: "repaired" }],
  });
  const result = run(f, {
    action: "run",
    worktree: worktreeOf(f),
    provider: "codex",
  });
  const out = assertSucceeded(result) as StepOutput;
  assert.deepEqual(
    out.steps.map(({ action }) => action),
    ["implement", "review", "repair", "review"],
  );
  const calls = codexCalls(f);
  assert.equal(calls.length, 6);
  assert.deepEqual(out.usage, sumOf(calls.map(({ own }) => own)));
  const progress = result.stderr
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).total_usage);
  assert.deepEqual(
    progress,
    [1, 3, 4, 6].map((n) => sumOf(calls.slice(0, n).map(({ own }) => own))),
  );
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(summary.recorded_runs, [
    { provider: "codex", usage: out.usage },
  ]);
  assert.equal(
    summary.review_output_tokens,
    sumOf(
      calls.filter((call) => call.role !== "implement").map((call) => call.own),
    ).output_tokens,
  );
  assert.deepEqual(
    (summary.usage_history as Record<string, unknown>[]).map(
      (row: Record<string, unknown>) => [row.action, row.round],
    ),
    [
      ["implement", 1],
      ...Array(4).fill(["review", 1]),
      ["repair", 1],
      ...Array(4).fill(["review", 2]),
    ],
  );
  const implementCall = calls.find(
    ({ role }) => role === "implement",
  ) as CodexCall;
  assert.deepEqual(out.steps[0].usage, implementCall.own);
});

test("a self review that forks the implementing thread counts only its own call, and an independent review asked once more counts both of its calls", () => {
  const f = codexImplemented();
  fakeCodex(f, {
    self: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", message: "prose, not JSON" }],
    again: [{ thread: "t-ind", message: findingsOf([]) }],
  });
  const out = assertSucceeded(
    run(f, { action: "review", worktree: worktreeOf(f) }),
  ) as ReviewOutput;
  const calls = codexCalls(f);
  const self = calls.find(({ role }) => role === "self") as CodexCall;
  const independent = calls.find(
    ({ role }) => role === "independent",
  ) as CodexCall;
  const again = calls.find(({ role }) => role === "again") as CodexCall;
  assert.deepEqual(again.args.slice(0, 3), ["exec", "resume", "t-ind"]);
  assert.deepEqual(self.total, sumOf([USAGE, self.own]));
  assert.deepEqual(out.reviews.self.usage, self.own);
  assert.deepEqual(
    out.reviews.independent.usage,
    sumOf([independent.own, again.own]),
  );
});

test("a review whose self side is readable and whose independent side is not shows only the self call in the run step", () => {
  const f = codexImplemented();
  fakeCodex(f, {
    self: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", exit: 3 }],
  });
  const out = assertStopped(
    run(f, { action: "run", worktree: worktreeOf(f) }),
    "review-failed",
  ) as StepOutput;
  const self = codexCalls(f).find(({ role }) => role === "self") as CodexCall;
  assert.deepEqual(
    out.steps.map(({ action }) => action),
    ["review"],
  );
  assert.deepEqual(out.steps[0].usage, self.own);
  assert.deepEqual(out.usage, self.own);
});

const rejectedReview = (f: Fixture): void => {
  fakeCodex(f, {
    self: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", message: findingsOf([SELF_REQUIRED]) }],
    resume: [{ thread: "t-impl", change: true, message: "repaired" }],
  });
  assert.equal(run(f, { action: "review", worktree: worktreeOf(f) }).status, 0);
};

interface StoredUsage extends Record<string, unknown> {
  provider: string;
  thread_usage: Record<string, Usage>;
  implement: Record<string, unknown>;
  reviews: Record<string, Record<string, unknown>>[];
  repairs: Record<string, unknown>[];
  rereads: Record<string, unknown>[];
}

const storedOf = (f: Fixture) => launchRecord(worktreeOf(f)) as StoredUsage;

test("missing thread usage on a completed Codex session stops repair without reconstructing costs", () => {
  const f = codexImplemented();
  rejectedReview(f);
  rewriteLaunch(f, ({ thread_usage: _, ...rest }) => rest);
  const before = launchRecord(worktreeOf(f));
  assertStopped(
    run(f, { action: "repair", worktree: worktreeOf(f) }),
    "not-prepared",
  );
  assert.deepEqual(launchRecord(worktreeOf(f)), before);
});

test("a component of the returned total that is below the recorded total of the thread counts as 0", () => {
  const f = codexImplemented();
  rejectedReview(f);
  rewriteLaunch(f, (stored) => {
    (stored.thread_usage as Record<string, Usage>)["t-impl"].output_tokens =
      1_000_000;
    return stored;
  });
  const result = run(f, { action: "repair", worktree: worktreeOf(f) });
  assert.equal(result.status, 0, result.stdout);
  const repairCall = codexCalls(f).find(
    ({ role }) => role === "resume",
  ) as CodexCall;
  assert.deepEqual(outputOf(result).usage, {
    input_tokens: repairCall.own.input_tokens,
    cached_input_tokens: repairCall.own.cached_input_tokens,
    output_tokens: 0,
  });
});

test("after a reread stops with commit-failed, the reread of the next run counts only its own call", () => {
  const f = agreedAfterChange(codexImplemented);
  fakeCodex(f, {
    resume: [{ thread: "t-impl", change: true, message: "reread once" }],
  });
  const hook = spawnSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit"],
    { cwd: worktreeOf(f), encoding: "utf8" },
  ).stdout.trim();
  writeFileSync(hook, "#!/bin/sh\necho rejected by the hook >&2\nexit 1\n", {
    mode: 0o755,
  });
  const first = assertStopped(
    run(f, { action: "run", worktree: worktreeOf(f) }),
    "commit-failed",
  ) as StepOutput;
  assert.deepEqual(
    first.steps.map(({ action }) => action),
    ["reread"],
  );
  assert.ok(!("rereads" in launchRecord(worktreeOf(f))));
  rmSync(hook);
  fakeCodex(f, {
    resume: [{ thread: "t-impl", change: true, message: "reread twice" }],
    self: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", message: findingsOf([]) }],
  });
  rmSync(join(f.logs, "codex-calls"));
  const second = run(f, { action: "run", worktree: worktreeOf(f) });
  const out = outputOf(second) as StepOutput;
  assert.equal(out.steps[0].action, "reread", second.stdout);
  const rereadCall = codexCalls(f).find(
    ({ role }) => role === "resume",
  ) as CodexCall;
  assert.deepEqual(out.steps[0].usage, rereadCall.own);
  const stored = storedOf(f);
  assert.deepEqual(stored.rereads[0].usage, rereadCall.own);
  assert.ok(!("thread_usage" in stored.rereads[0]));
  assert.deepEqual(stored.thread_usage["t-impl"], rereadCall.total);
});

test("a --provider that differs from the recorded provider stops with provider-mismatch naming both, without starting a child", () => {
  const f = codexImplemented();
  refusing(f, "claude");
  fakeCodex(f, {});
  for (const action of [
    "implement",
    "review",
    "repair",
    "reread",
    "continue",
    "run",
  ] as const) {
    const out = assertStopped(
      run(f, { action, worktree: worktreeOf(f), provider: "claude" }),
      "provider-mismatch",
    );
    assert.match(String(out.detail), /codex/, action);
    assert.match(String(out.detail), /claude/, action);
    if (action === "run") assert.equal(out.provider, "codex");
  }
  assert.equal(callCount(f, "claude"), 0);
  assert.deepEqual(codexCalls(f), []);
});

test("implement --fresh with a different --provider starts that provider and records it", () => {
  const f = codexImplemented();
  assert.ok("thread_usage" in launchRecord(worktreeOf(f)));
  answeringClaude(f);
  const result = implementAt(f, { fresh: true, provider: "claude" });
  assert.equal(result.status, 0, result.stdout);
  assert.equal(callCount(f, "claude"), 1);
  assert.equal(launchRecord(worktreeOf(f)).provider, "claude");
  assert.ok(!("thread_usage" in launchRecord(worktreeOf(f))));
});

test("a session without a recorded provider cannot resume under an explicit or default provider", () => {
  const f = prepared();
  answeringClaude(f);
  assert.equal(implementAt(f).status, 0);
  const path = launchPathOf(f);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  delete stored.provider;
  writeFileSync(path, JSON.stringify(stored));
  for (const flags of [{}, { provider: "codex" }] as const) {
    assertStopped(
      run(f, { action: "review", worktree: worktreeOf(f), ...flags }),
      "not-prepared",
    );
    assert.deepEqual(launchRecord(worktreeOf(f)), stored);
  }
});

testProviderHolders("codex", codexImplemented);

test("a worktree recorded as claude keeps starting claude while CODEX_THREAD_ID is set and no --provider is given", () => {
  const f = prepared();
  answeringClaude(f);
  assert.equal(implementAt(f).status, 0);
  fakeCodex(f, {});
  const result = run(
    f,
    { action: "review", worktree: worktreeOf(f) },
    { CODEX_THREAD_ID: "parent-thread" },
  );
  assert.ok(callCount(f, "claude") > 1, result.stdout);
  assert.deepEqual(codexCalls(f), []);
});

test("launch.ts passes -m to codex only when --model is given", () => {
  const plain = prepared();
  fakeCodex(plain, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(plain, { provider: "codex" }).status, 0);
  assert.ok(!codexCalls(plain)[0].args.includes("-m"));
  assert.ok(!codexCalls(plain)[0].args.includes("opus"));

  const given = prepared();
  fakeCodex(given, { implement: [IMPLEMENTED] });
  assert.equal(
    implementAt(given, { provider: "codex", model: "gpt-5.5" }).status,
    0,
  );
  const { args } = codexCalls(given)[0];
  assert.equal(args[args.indexOf("-m") + 1], "gpt-5.5");
});

test("after launch.ts is ended by SIGTERM while both review codex runs wait, its TMPDIR holds no launch-codex-schema- directory and both codex runs end", async () => {
  const f = codexImplemented();
  const temp = join(f.root, "launch-tmp");
  mkdirSync(temp);
  fakeCodex(f, {
    self: [{ thread: "t-self", hang: true }],
    independent: [{ thread: "t-ind", hang: true }],
  });
  const { child, closed } = spawnLaunch(
    f,
    { action: "review", worktree: worktreeOf(f) },
    { TMPDIR: temp },
  );
  const schemaDirs = () =>
    readdirSync(temp).filter((name) => name.startsWith("launch-codex-schema-"));
  try {
    assert.ok(
      await waitFor(() => hangingPids(f).length === 2, 20_000),
      "both review codex runs started",
    );
    assert.equal(
      schemaDirs().length,
      2,
      "the schema directory of each review exists before the signal",
    );
    child.kill("SIGTERM");
    assert.equal((await closed).code, 143);
    assert.deepEqual(schemaDirs(), []);
    assert.ok(
      await waitFor(() => !hangingPids(f).some(isAlive), 5_000),
      "both codex runs end within 5 seconds",
    );
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    killPids(hangingPids(f));
  }
});

for (const grandchild of [false, true]) {
  const name =
    "when launch.json cannot be written at thread.started, implement ends codex within 5 seconds and stops with child-failed, exiting 1";
  test(
    grandchild ? `${name} and its detached grandchild ends` : name,
    { timeout: 60_000 },
    async (context) => {
      if (grandchild && skipIfPsUnavailable(context)) return;
      const f = prepared();
      fakeCodex(f, {
        implement: [
          {
            breakLaunch: launchPathOf(f),
            thread: "t-lost",
            hang: true,
            grandchild,
          },
        ],
      });
      await checkImplementationExit(
        f,
        "codex",
        grandchild ? join(f.logs, "grandchild") : undefined,
        {
          writeFailure: [
            /could not write the thread id t-lost to launch\.json/,
          ],
        },
      );
    },
  );
}

test(
  "review totals across sessions and restarts equal the increase in session peaks since the first review",
  { timeout: 30000 },
  async () => {
    const event = fc.record({
      session: fc.integer({ min: 1, max: 5 }),
      reading: fc.integer({ min: 0, max: 10 }),
      review: fc.integer({ min: 1, max: 5 }).map((n) => n === 1),
      restart: fc.boolean(),
    });
    await fc.assert(
      fc.property(
        fc.array(event, { minLength: 64, maxLength: 64 }),
        (events) => {
          const root = mkdtempSync(join(tmpdir(), "review-usage-"));
          try {
            const peaks = new Map<number, number>();
            const sum = () => [...peaks.values()].reduce((a, b) => a + b, 0);
            let baseline: number | undefined;
            let read = reviewTotalReader();
            for (const [
              index,
              { session, reading, review, restart },
            ] of events.entries()) {
              if (restart) read = reviewTotalReader();
              if (review) baseline ??= sum();
              peaks.set(session, Math.max(peaks.get(session) ?? 0, reading));
              recordUsage(
                root,
                { action: review ? "review" : "implement", round: index + 1 },
                "codex",
                {
                  session_id: String(session),
                  output_tokens: reading,
                  duration_ms: 1,
                  cost_usd: null,
                },
              );
              const expected = baseline === undefined ? null : sum() - baseline;
              assert.equal(
                read(root),
                expected,
                `incremental step ${index + 1}`,
              );
              assert.equal(
                usageOf(root).review_output_tokens,
                expected,
                `full step ${index + 1}`,
              );
            }
          } finally {
            rmSync(root, { recursive: true, force: true });
          }
        },
      ),
      { seed: 144, numRuns: 64 },
    );
  },
);

test("incremental review totals match fresh reads after appends, edits and truncation", (t) => {
  const root = mkdtempSync(join(tmpdir(), "review-usage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const total = reviewTotalReader();
  const path = join(root, "usage.jsonl");
  assert.equal(total(root), null);
  const row = (action: string, output_tokens: number) =>
    JSON.stringify({
      action,
      provider: "codex",
      session_id: "same",
      output_tokens,
      baseline: 5,
    });
  const first = row("implement", 10) + "\n";
  const review = row("review", 32);
  const next = row("repair", 40);
  for (const [text, expected] of [
    [first, null],
    [first + review + "\n", 22],
    [first + review + "\n" + next, 30],
    [first + review + "\n" + next + "\n", 30],
    [first + review + "\n" + row("repair", 42) + "\n", 32],
    [review + "\n" + next + "\n" + next + "\n", 35],
    ["", null],
    [review.slice(0, -1), null],
    [review, 27],
  ] as const) {
    writeFileSync(path, text);
    assert.deepEqual([total(root), total(root)], [expected, expected]);
    assert.equal(usageOf(root).review_output_tokens, expected);
    assert.equal(reviewTotalReader()(root), expected);
  }
});

test("review usage crosses 150000 without stopping, including after SIGTERM during repair", async () => {
  const previous = [
    { key: "1-independent-1", state: "fixed", reason: "seen fixed" },
  ];
  for (const restart of [false, true]) {
    const f = prepared();
    const worktree = worktreeOf(f);
    fakeCodex(f, {
      implement: [{ ...IMPLEMENTED, output: 200000 }],
      self: [
        { thread: "self-1", output: 349999, message: findingsOf([]) },
        {
          thread: "self-2",
          output: 200002,
          message: findingsOf([], { previous }),
        },
      ],
      independent: [
        { thread: "ind-1", output: 0, message: findingsOf([SELF_REQUIRED]) },
        {
          thread: "ind-2",
          output: null,
          message: findingsOf([], { previous }),
        },
      ],
      resume: [
        ...(restart ? [{ thread: "t-impl", hang: true }] : []),
        { thread: "t-impl", output: 200001, change: true, message: "repaired" },
      ],
    });
    const inspect = () =>
      outputOf(run(f, ["resume", worktree, "--inspect", "local"]));
    if (restart) {
      const { child, closed } = spawnLaunch(f, {
        action: "run",
        worktree,
        provider: "codex",
      });
      try {
        assert.ok(await waitFor(() => hangingPids(f).length === 1, 20_000));
        child.kill("SIGTERM");
        assert.equal((await closed).code, 143);
      } finally {
        if (child.exitCode === null) child.kill("SIGKILL");
        killPids(hangingPids(f));
      }
      const before = inspect();
      assert.equal(
        (before.summary as Record<string, unknown>).review_output_tokens,
        149999,
      );
      assert.doesNotMatch(String(before.local_report), /警告/);
    }
    const result = run(f, { action: "run", worktree, provider: "codex" });
    assert.equal(assertSucceeded(result).verdict, "accepted");
    const progress = result.stderr
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      progress.filter((step) => step.warning).map((step) => step.action),
      ["repair", "review"],
    );
    assert.match(progress.at(-2).warning, /150000/);
    const after = inspect();
    assert.equal(
      (after.summary as Record<string, unknown>).review_output_tokens,
      150001,
    );
    assert.match(String(after.local_report), /警告.*150001/);
    assert.match(String(after.local_report), /independent.*第2巡.*集計対象外/);
  }
});

test("retrying an invalid review with the same cumulative usage counts the session only once", () => {
  const f = codexImplemented();
  fakeCodex(f, {
    self: [{ thread: "self", output: 12, message: findingsOf([]) }],
    independent: [{ thread: "ind", output: 42, message: "invalid" }],
    again: [{ thread: "ind", output: 42, message: findingsOf([]) }],
  });
  const worktree = worktreeOf(f);
  assertSucceeded(run(f, { action: "run", worktree }));
  const summary = outputOf(run(f, { action: "inspect", worktree }));
  assert.equal(summary.review_output_tokens, 52);
  const history = summary.usage_history as Record<string, unknown>[];
  assert.deepEqual(
    history
      .filter((row) => row.side === "independent")
      .map((row) => row.output_tokens),
    [42, 0],
  );
});

test("a blocked implementation accounts for the completed turn in progress and inspection", () => {
  const f = prepared();
  fakeCodex(f, {
    implement: [
      {
        thread: "stopped",
        message: {
          outside: "preflight:cache",
          cannot_reach: "none",
          better_approach: "none",
        },
      },
    ],
  });
  const worktree = worktreeOf(f);
  const result = run(f, { action: "run", worktree, provider: "codex" });
  const out = assertStopped(result, "check-environment");
  const [call] = codexCalls(f);
  assert.deepEqual(out.usage, call.own);
  assert.deepEqual(JSON.parse(result.stderr).total_usage, call.own);
  const [row] = outputOf(run(f, { action: "inspect", worktree }))
    .usage_history as Record<string, unknown>[];
  assert.equal(row.input_tokens, call.own.input_tokens);
  assert.equal(row.cached_input_tokens, call.own.cached_input_tokens);
  assert.equal(row.role, "implement");
  assert.ok(Number(row.prompt_bytes) > 0);
});
