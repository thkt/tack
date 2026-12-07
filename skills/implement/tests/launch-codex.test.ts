/// <reference types="node" />
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  agreedAfterChange,
  assertStopped,
  FAKE_ADAPTER,
  type Fixture,
  holderFile,
  holdersOf,
  implementRecordOf,
  isolatedEnv,
  launchPathOf,
  launchRecord,
  outputOf,
  prepared,
  PUBLISHED,
  QUOTED,
  run,
  SCRIPT,
  waitFor,
  worktreeOf,
  removeCreatedRootsAfterAll,
  scratchParentOf,
} from "./_launch-fixture.ts";

import { assertGrandchildEnded, cleanGrandchild, isAlive, skipIfPsUnavailable, spawnGrandchild, waitForChildExit } from "./_session-fixture.ts";

removeCreatedRootsAfterAll();

interface CodexTurn {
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

const USAGE = { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 };

function fakeCodex(f: Fixture, plan: CodexPlan): void {
  writeFileSync(join(f.logs, "codex-plan.json"), JSON.stringify(plan));
  writeFileSync(
    join(f.bin, "codex"),
    `#!/usr/bin/env bun
const fs = require("node:fs");
const logs = process.env.LOGS;
const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, "utf8");
const schema = args.includes("--output-schema");
const role = args[1] === "fork" ? "self" : args[1] === "resume" ? (schema ? "again" : "resume") : schema ? "independent" : "implement";
if (schema) fs.copyFileSync(args[args.indexOf("--output-schema") + 1], logs + "/codex-schema-" + role + ".json");
const log = logs + "/codex-calls";
const index = (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\\n") : []).filter((line) => line.startsWith(role + " ")).length;
const turn = (JSON.parse(fs.readFileSync(logs + "/codex-plan.json", "utf8"))[role] || [])[index] || {};
let n = 1;
for (;;) {
  try {
    fs.closeSync(fs.openSync(logs + "/codex-n-" + n, "wx"));
    break;
  } catch {
    n += 1;
  }
}
const own = Object.fromEntries(Object.entries(${JSON.stringify(USAGE)}).map(([key, value]) => [key, value * n]));
const totalFile = (id) => logs + "/codex-thread-" + id + ".json";
const parent = args[1] === "fork" || args[1] === "resume" ? args[2] : null;
const earlier = parent !== null && fs.existsSync(totalFile(parent)) ? JSON.parse(fs.readFileSync(totalFile(parent), "utf8")) : {};
const total = Object.fromEntries(Object.entries(own).map(([key, value]) => [key, (earlier[key] || 0) + value]));
const thread = args[1] === "resume" ? args[2] : turn.thread;
if (turn.thread && thread) fs.writeFileSync(totalFile(thread), JSON.stringify(total));
fs.appendFileSync(log, role + " " + JSON.stringify({ args, stdin, env: { CODEX_THREAD_ID: process.env.CODEX_THREAD_ID ?? null }, n, own, total }) + "\\n");
const say = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
if (turn.hang) fs.appendFileSync(logs + "/codex-hanging", process.pid + "\\n");
if (turn.grandchild) { ${spawnGrandchild(join(f.logs, "grandchild"))} }
if (turn.breakLaunch) {
  fs.rmSync(turn.breakLaunch);
  fs.mkdirSync(turn.breakLaunch);
}
if (turn.thread) say({ type: "thread.started", thread_id: turn.thread });
if (turn.hang) {
  const until = Date.now() + 30000;
  while (Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  process.exit(4);
}
say({ type: "turn.started" });
if (turn.errorItem) say({ type: "item.completed", item: { id: "item_0", type: "error", message: "unknown config key" } });
if (turn.change) fs.appendFileSync("CHANGE.md", role + " " + index + "\\n");
if (turn.message !== undefined) {
  say({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: "an earlier message" } });
  say({ type: "item.completed", item: { id: "item_2", type: "agent_message", text: typeof turn.message === "string" ? turn.message : JSON.stringify(turn.message) } });
}
if (!turn.noTurn) say({ type: "turn.completed", usage: total });
if (turn.stderr) process.stderr.write(turn.stderr);
process.exit(turn.exit || 0);
`,
    { mode: 0o755 },
  );
}

function refusingClaude(f: Fixture): void {
  writeFileSync(join(f.bin, "claude"), `#!/bin/sh\necho called >> "$LOGS/claude-calls"\nexit 9\n`, { mode: 0o755 });
}

function answeringClaude(f: Fixture): void {
  writeFileSync(
    join(f.bin, "claude"),
    `#!/bin/sh\necho called >> "$LOGS/claude-calls"\ncat > /dev/null\necho change >> CHANGE.md\necho '{"type":"result","session_id":"s-1","result":"finished","total_cost_usd":0.5,"duration_ms":1200}'\n`,
    { mode: 0o755 },
  );
}

type Usage = typeof USAGE;

interface CodexCall {
  role: string;
  args: string[];
  stdin: string;
  env: Record<string, unknown>;
  n: number;
  own: Usage;
  total: Usage;
}

const sumOf = (usages: Usage[]): Usage =>
  usages.reduce((sum, usage) => ({
    input_tokens: sum.input_tokens + usage.input_tokens,
    cached_input_tokens: sum.cached_input_tokens + usage.cached_input_tokens,
    output_tokens: sum.output_tokens + usage.output_tokens,
  }), { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 });

const codexCalls = (f: Fixture): CodexCall[] =>
  existsSync(join(f.logs, "codex-calls"))
    ? readFileSync(join(f.logs, "codex-calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => ({ role: line.slice(0, line.indexOf(" ")), ...JSON.parse(line.slice(line.indexOf(" ") + 1)) }))
    : [];

const claudeCalls = (f: Fixture): number =>
  existsSync(join(f.logs, "claude-calls")) ? readFileSync(join(f.logs, "claude-calls"), "utf8").split("\n").filter(Boolean).length : 0;

const implementAt = (f: Fixture, args: string[] = [], env: Record<string, string> = {}) =>
  run(f, ["implement", "--worktree", worktreeOf(f), ...args], env);

const hangingPids = (f: Fixture): number[] => {
  const file = join(f.logs, "codex-hanging");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : [];
};

const endHanging = (f: Fixture): void => {
  for (const pid of hangingPids(f)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
};

const launchEnvOf = (f: Fixture, extra: Record<string, string> = {}) =>
  isolatedEnv({ PATH: `${f.bin}:${process.env.PATH}`, LOGS: f.logs, NODE: process.execPath, LAUNCH_CAPTURE_ADAPTER: join(f.bin, FAKE_ADAPTER), LAUNCH_SCRATCH_PARENT: scratchParentOf(f), ...extra });

const IMPLEMENTED: CodexTurn = { thread: "t-impl", change: true, message: "implemented the change" };

const findingsOf = (findings: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
  findings,
  verified: "checked",
  ...PUBLISHED,
  ...extra,
});

const REQUIRED = { ...QUOTED, location: "a.ts:1", condition: "c1", problem: "p1", action: "a1" };

const codexImplemented = (): Fixture => {
  const f = prepared();
  refusingClaude(f);
  fakeCodex(f, { implement: [IMPLEMENTED] });
  const result = implementAt(f, ["--provider", "codex"]);
  assert.equal(result.status, 0, result.stdout);
  rmSync(join(f.logs, "codex-calls"));
  return f;
};

test("implement starts codex when CODEX_THREAD_ID is set and no --provider is given, and claude when it is not set", () => {
  const withThread = prepared();
  refusingClaude(withThread);
  fakeCodex(withThread, { implement: [IMPLEMENTED] });
  const started = implementAt(withThread, [], { CODEX_THREAD_ID: "parent-thread" });
  assert.equal(started.status, 0, started.stdout);
  assert.deepEqual(codexCalls(withThread).map(({ role }) => role), ["implement"]);
  assert.equal(claudeCalls(withThread), 0);
  assert.equal(launchRecord(worktreeOf(withThread)).provider, "codex");

  const without = prepared();
  answeringClaude(without);
  fakeCodex(without, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(without).status, 0);
  assert.equal(claudeCalls(without), 1);
  assert.deepEqual(codexCalls(without), []);
  assert.equal(launchRecord(worktreeOf(without)).provider, "claude");
});

test("--provider overrides CODEX_THREAD_ID in both directions", () => {
  const toClaude = prepared();
  answeringClaude(toClaude);
  fakeCodex(toClaude, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(toClaude, ["--provider", "claude"], { CODEX_THREAD_ID: "parent-thread" }).status, 0);
  assert.equal(claudeCalls(toClaude), 1);
  assert.deepEqual(codexCalls(toClaude), []);

  const toCodex = prepared();
  refusingClaude(toCodex);
  fakeCodex(toCodex, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(toCodex, ["--provider", "codex"]).status, 0);
  assert.equal(claudeCalls(toCodex), 0);
  assert.deepEqual(codexCalls(toCodex).map(({ role }) => role), ["implement"]);
});

test("a --provider value other than claude or codex prints the usage and exits 2 on each of the six actions", () => {
  const f = prepared();
  for (const action of ["implement", "review", "repair", "reread", "continue", "run"]) {
    const result = run(f, [action, "--worktree", worktreeOf(f), "--provider", "gpt"]);
    assert.equal(result.status, 2, action);
    assert.equal(result.stdout, "", action);
    assert.match(result.stderr, /^usage: /, action);
  }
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
  const result = implementAt(f, ["--provider", "codex"]);
  assert.equal(result.status, 0, result.stdout);
  const out = outputOf(result);
  assert.equal(out.ok, true);
  assert.equal(out.session_id, "t-impl");
  assert.deepEqual(out.usage, USAGE);
  assert.ok(!("cost_usd" in out));
  assert.equal(typeof out.duration_ms, "number");
});

test("a codex run that exits 0 without turn.completed, or exits non-zero, stops with child-failed naming codex exec", () => {
  for (const turn of [{ ...IMPLEMENTED, noTurn: true }, { ...IMPLEMENTED, exit: 3 }]) {
    const f = prepared();
    fakeCodex(f, { implement: [turn] });
    const out = assertStopped(implementAt(f, ["--provider", "codex"]), "child-failed");
    assert.match(String(out.detail), /codex exec/, JSON.stringify(turn));
  }
});

test("after codex is stopped before thread.started, the next implement starts a new session", () => {
  const f = prepared();
  fakeCodex(f, { implement: [{ exit: 3 }, IMPLEMENTED] });
  assertStopped(implementAt(f, ["--provider", "codex"]), "child-failed");
  assert.ok(!("session_id" in implementRecordOf(f)));
  assert.equal(implementAt(f).status, 0);
  assert.deepEqual(codexCalls(f).map(({ role }) => role), ["implement", "implement"]);
});

for (const grandchild of [false, true]) {
  const name = "after launch.ts is ended by SIGTERM while codex runs past thread.started, launch.json holds the thread id and the next implement resumes it";
  test(grandchild ? `${name} and its detached grandchild ends` : name, { timeout: 60_000 }, async (context) => {
    if (grandchild && skipIfPsUnavailable(context)) return;
    const f = prepared();
    fakeCodex(f, { implement: [{ thread: "t-held", hang: true, grandchild }], resume: [{ thread: "t-held", change: true, message: "resumed" }] });
    const child = spawn(SCRIPT, ["implement", "--worktree", worktreeOf(f), "--provider", "codex"], {
      stdio: ["ignore", "ignore", "ignore"],
      env: launchEnvOf(f),
    });
    const closed = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
    try {
      const recorded = () => hangingPids(f).length === 1 && implementRecordOf(f).session_id === "t-held";
      assert.ok(await waitFor(recorded, 20_000), "launch.json holds the thread id while codex still runs");
      child.kill("SIGTERM");
      assert.equal(await waitForChildExit(closed, "launch.ts"), 143);
      if (grandchild) await assertGrandchildEnded(join(f.logs, "grandchild"));
      assert.ok(await waitFor(() => !hangingPids(f).some(isAlive), 5_000), "the codex launch.ts started ends within 5 seconds");
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      endHanging(f);
      if (grandchild) cleanGrandchild(join(f.logs, "grandchild"));
    }
    assert.equal(implementRecordOf(f).session_id, "t-held");
    const result = implementAt(f);
    assert.equal(result.status, 0, result.stdout);
    assert.equal(outputOf(result).resumed, true);
    const resumed = codexCalls(f).filter(({ role }) => role === "resume");
    assert.equal(resumed.length, 1);
    assert.deepEqual(resumed[0].args.slice(0, 3), ["exec", "resume", "t-held"]);
    assert.notDeepEqual(resumed[0].total, resumed[0].own);
    assert.deepEqual(outputOf(result).usage, resumed[0].total);
    assert.deepEqual(implementRecordOf(f).usage, resumed[0].total);
  });
}

test("after a resume that ends with no rollout found for thread id, implement starts a new codex session", () => {
  const f = prepared();
  fakeCodex(f, {
    implement: [{ thread: "t-gone", exit: 3 }, { thread: "t-new", change: true, message: "started again" }],
    resume: [{ exit: 1, stderr: "Error: no rollout found for thread id t-gone\n" }],
  });
  assertStopped(implementAt(f, ["--provider", "codex"]), "child-failed");
  assert.equal(implementRecordOf(f).session_id, "t-gone");
  const result = implementAt(f);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(codexCalls(f).map(({ role }) => role), ["implement", "resume", "implement"]);
  assert.equal(codexCalls(f)[1].args[2], "t-gone");
  assert.equal(implementRecordOf(f).session_id, "t-new");
  assert.equal(launchRecord(worktreeOf(f)).provider, "codex");
});

test("review reads findings from the last agent_message JSON, and asks a review whose message has no such shape once more with codex exec resume <its id>", () => {
  const f = codexImplemented();
  fakeCodex(f, {
    self: [{ thread: "t-self", message: "prose, not JSON" }],
    again: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", message: findingsOf([REQUIRED]) }],
  });
  const result = run(f, ["review", "--worktree", worktreeOf(f)]);
  assert.equal(result.status, 0, result.stdout);
  const out = outputOf(result) as Record<string, unknown> & { reviews: Record<string, Record<string, unknown>>; required: Record<string, unknown>[] };
  assert.equal(out.verdict, "rejected");
  assert.deepEqual(out.required.map(({ key }) => key), ["1-independent-1"]);
  const calls = codexCalls(f);
  const self = calls.find(({ role }) => role === "self");
  const again = calls.filter(({ role }) => role === "again");
  const independent = calls.find(({ role }) => role === "independent");
  assert.ok(self && independent);
  const twice = sumOf([self.own, again[0].own]);
  assert.deepEqual(out.reviews.self.usage, twice);
  assert.deepEqual(out.reviews.independent.usage, independent.own);
  assert.ok(!("thread_usage" in out.reviews.self));
  const stored = launchRecord(worktreeOf(f)) as { reviews: Record<string, Record<string, unknown>>[] };
  const recorded = stored.reviews[stored.reviews.length - 1];
  assert.deepEqual(recorded.self.usage, twice);
  assert.deepEqual(recorded.self.thread_usage, again[0].total);
  assert.deepEqual(recorded.independent.thread_usage, independent.total);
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
    independent: [{ thread: "t-ind", message: findingsOf([REQUIRED]) }],
  });
  const result = run(f, ["review", "--worktree", worktreeOf(f)]);
  assert.equal(result.status, 0, result.stdout);
  for (const role of ["self", "independent"]) {
    const schema = JSON.parse(readFileSync(join(f.logs, `codex-schema-${role}.json`), "utf8"));
    const finding = schema.properties.findings.items;
    assert.deepEqual(Object.keys(finding.properties).sort(), ["action", "condition", "location", "problem", "proof", "quote"], role);
    assert.deepEqual(finding.properties.proof.properties.kind.enum, ["none", "test", "ast-grep"], role);
    assert.ok(!finding.required.includes("required"), role);
  }
  const out = outputOf(result) as { reviews: Record<string, Record<string, unknown>> };
  const stored = launchRecord(worktreeOf(f)) as { reviews: Record<string, Record<string, unknown>>[] };
  for (const side of ["self", "independent"]) {
    assert.ok(!Object.hasOwn(out.reviews[side], "verdict"), side);
    assert.ok(!Object.hasOwn(stored.reviews[0][side], "verdict"), side);
  }
});

test("run on a worktree implemented with codex keeps using codex without a flag or CODEX_THREAD_ID, reads previous from the second review, and returns provider, usage, and a 0 cost_usd", () => {
  const f = codexImplemented();
  refusingClaude(f);
  const previous = (state: string) => [{ key: "1-independent-1", state, reason: `seen ${state}` }];
  fakeCodex(f, {
    self: [{ thread: "t-self-1", message: findingsOf([]) }, { thread: "t-self-2", message: findingsOf([], { previous: previous("fixed") }) }],
    independent: [
      { thread: "t-ind-1", message: findingsOf([REQUIRED]) },
      { thread: "t-ind-2", message: findingsOf([], { previous: previous("fixed") }) },
    ],
    resume: [{ thread: "t-impl", change: true, message: "repaired" }],
  });
  const result = run(f, ["run", "--worktree", worktreeOf(f)]);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const out = outputOf(result) as Record<string, unknown> & { steps: Record<string, unknown>[] };
  assert.equal(claudeCalls(f), 0);
  assert.deepEqual(out.steps.map(({ action }) => action), ["review", "repair", "review"]);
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
  const stored = launchRecord(worktreeOf(f)) as Record<string, unknown> & {
    implement: Record<string, unknown>;
    reviews: Record<string, Record<string, unknown>>[];
    repairs: Record<string, unknown>[];
  };
  assert.equal(stored.provider, "codex");
  const lastReview = stored.reviews[stored.reviews.length - 1];
  const lastOf = (role: string) => calls.filter((call) => call.role === role).at(-1) as CodexCall;
  for (const [label, record, usage, total] of [
    ["implement", stored.implement, USAGE, USAGE],
    ["self", lastReview.self, lastOf("self").own, lastOf("self").total],
    ["independent", lastReview.independent, lastOf("independent").own, lastOf("independent").total],
    ["repair", stored.repairs[stored.repairs.length - 1], repairCall.own, sumOf([USAGE, repairCall.own])],
  ] as const) {
    assert.deepEqual(record.usage, usage, label);
    assert.deepEqual(record.thread_usage, total, label);
    assert.ok(!("cost_usd" in record), label);
  }
});

test("a codex run that implements, reviews, repairs, and reviews again totals exactly the own usage of every codex call", () => {
  const f = prepared();
  refusingClaude(f);
  const previous = [{ key: "1-independent-1", state: "fixed", reason: "seen fixed" }];
  fakeCodex(f, {
    implement: [IMPLEMENTED],
    self: [{ thread: "t-self-1", message: findingsOf([]) }, { thread: "t-self-2", message: findingsOf([], { previous }) }],
    independent: [{ thread: "t-ind-1", message: findingsOf([REQUIRED]) }, { thread: "t-ind-2", message: findingsOf([], { previous }) }],
    resume: [{ thread: "t-impl", change: true, message: "repaired" }],
  });
  const result = run(f, ["run", "--worktree", worktreeOf(f), "--provider", "codex"]);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const out = outputOf(result) as Record<string, unknown> & { steps: Record<string, unknown>[] };
  assert.deepEqual(out.steps.map(({ action }) => action), ["implement", "review", "repair", "review"]);
  const calls = codexCalls(f);
  assert.equal(calls.length, 6);
  assert.deepEqual(out.usage, sumOf(calls.map(({ own }) => own)));
  const implementCall = calls.find(({ role }) => role === "implement") as CodexCall;
  assert.deepEqual(out.steps[0].usage, implementCall.own);
});

test("a self review that forks the implementing thread counts only its own call, and an independent review asked once more counts both of its calls", () => {
  const f = codexImplemented();
  fakeCodex(f, {
    self: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", message: "prose, not JSON" }],
    again: [{ thread: "t-ind", message: findingsOf([]) }],
  });
  const result = run(f, ["review", "--worktree", worktreeOf(f)]);
  assert.equal(result.status, 0, result.stdout);
  const out = outputOf(result) as Record<string, unknown> & { reviews: Record<string, Record<string, unknown>> };
  const calls = codexCalls(f);
  const self = calls.find(({ role }) => role === "self") as CodexCall;
  const independent = calls.find(({ role }) => role === "independent") as CodexCall;
  const again = calls.find(({ role }) => role === "again") as CodexCall;
  assert.deepEqual(again.args.slice(0, 3), ["exec", "resume", "t-ind"]);
  assert.deepEqual(self.total, sumOf([USAGE, self.own]));
  assert.deepEqual(out.reviews.self.usage, self.own);
  assert.deepEqual(out.reviews.independent.usage, sumOf([independent.own, again.own]));
});

test("a review whose self side is readable and whose independent side is not shows only the self call in the run step", () => {
  const f = codexImplemented();
  fakeCodex(f, {
    self: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", exit: 3 }],
  });
  const out = assertStopped(run(f, ["run", "--worktree", worktreeOf(f)]), "review-failed") as Record<string, unknown> & { steps: Record<string, unknown>[] };
  const self = codexCalls(f).find(({ role }) => role === "self") as CodexCall;
  assert.deepEqual(out.steps.map(({ action }) => action), ["review"]);
  assert.deepEqual(out.steps[0].usage, self.own);
  assert.deepEqual(out.usage, self.own);
});

const rejectedReview = (f: Fixture): void => {
  fakeCodex(f, {
    self: [{ thread: "t-self", message: findingsOf([]) }],
    independent: [{ thread: "t-ind", message: findingsOf([REQUIRED]) }],
    resume: [{ thread: "t-impl", change: true, message: "repaired" }],
  });
  assert.equal(run(f, ["review", "--worktree", worktreeOf(f)]).status, 0);
};

interface StoredUsage {
  thread_usage?: Record<string, Usage>;
  implement: Record<string, unknown>;
}

const editLaunch = (f: Fixture, edit: (stored: StoredUsage) => void): void => {
  const stored = JSON.parse(readFileSync(launchPathOf(f), "utf8")) as StoredUsage;
  edit(stored);
  writeFileSync(launchPathOf(f), JSON.stringify(stored));
};

test("on a launch.json without the top-level thread_usage, a repair subtracts the usage of the implement record of the same thread", () => {
  const f = codexImplemented();
  rejectedReview(f);
  const legacy = { input_tokens: 5, cached_input_tokens: 2, output_tokens: 1 };
  editLaunch(f, (stored) => {
    delete stored.thread_usage;
    delete stored.implement.thread_usage;
    stored.implement.usage = legacy;
  });
  const result = run(f, ["repair", "--worktree", worktreeOf(f)]);
  assert.equal(result.status, 0, result.stdout);
  const repairCall = codexCalls(f).find(({ role }) => role === "resume") as CodexCall;
  assert.deepEqual(repairCall.total, sumOf([USAGE, repairCall.own]));
  const expected = {
    input_tokens: repairCall.total.input_tokens - legacy.input_tokens,
    cached_input_tokens: repairCall.total.cached_input_tokens - legacy.cached_input_tokens,
    output_tokens: repairCall.total.output_tokens - legacy.output_tokens,
  };
  assert.deepEqual(outputOf(result).usage, expected);
});

test("a component of the returned total that is below the recorded total of the thread counts as 0", () => {
  const f = codexImplemented();
  rejectedReview(f);
  editLaunch(f, (stored) => {
    (stored.thread_usage as Record<string, Usage>)["t-impl"].output_tokens = 1_000_000;
  });
  const result = run(f, ["repair", "--worktree", worktreeOf(f)]);
  assert.equal(result.status, 0, result.stdout);
  const repairCall = codexCalls(f).find(({ role }) => role === "resume") as CodexCall;
  assert.deepEqual(outputOf(result).usage, { input_tokens: repairCall.own.input_tokens, cached_input_tokens: repairCall.own.cached_input_tokens, output_tokens: 0 });
});

test("after a reread stops with commit-failed, the reread of the next run counts only its own call", () => {
  const f = agreedAfterChange(codexImplemented);
  fakeCodex(f, { resume: [{ thread: "t-impl", change: true, message: "reread once" }] });
  const hook = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit"], { cwd: worktreeOf(f), encoding: "utf8" }).stdout.trim();
  writeFileSync(hook, "#!/bin/sh\necho rejected by the hook >&2\nexit 1\n", { mode: 0o755 });
  const first = assertStopped(run(f, ["run", "--worktree", worktreeOf(f)]), "commit-failed") as Record<string, unknown> & { steps: Record<string, unknown>[] };
  assert.deepEqual(first.steps.map(({ action }) => action), ["reread"]);
  assert.ok(!("rereads" in launchRecord(worktreeOf(f))));
  rmSync(hook);
  fakeCodex(f, { resume: [{ thread: "t-impl", change: true, message: "reread twice" }], self: [{ thread: "t-self", message: findingsOf([]) }], independent: [{ thread: "t-ind", message: findingsOf([]) }] });
  rmSync(join(f.logs, "codex-calls"));
  const second = run(f, ["run", "--worktree", worktreeOf(f)]);
  const out = outputOf(second) as Record<string, unknown> & { steps: Record<string, unknown>[] };
  assert.equal(out.steps[0].action, "reread", second.stdout);
  const rereadCall = codexCalls(f).find(({ role }) => role === "resume") as CodexCall;
  assert.deepEqual(out.steps[0].usage, rereadCall.own);
  const stored = launchRecord(worktreeOf(f)) as { rereads: Record<string, unknown>[] };
  assert.deepEqual(stored.rereads[0].thread_usage, rereadCall.total);
});

test("a --provider that differs from the recorded provider stops with provider-mismatch naming both, without starting a child", () => {
  const f = codexImplemented();
  refusingClaude(f);
  fakeCodex(f, {});
  for (const action of ["implement", "review", "repair", "reread", "continue", "run"]) {
    const out = assertStopped(run(f, [action, "--worktree", worktreeOf(f), "--provider", "claude"]), "provider-mismatch");
    assert.match(String(out.detail), /codex/, action);
    assert.match(String(out.detail), /claude/, action);
    if (action === "run") assert.equal(out.provider, "codex");
  }
  assert.equal(claudeCalls(f), 0);
  assert.deepEqual(codexCalls(f), []);
});

test("implement --fresh with a different --provider starts that provider and records it", () => {
  const f = codexImplemented();
  assert.ok("thread_usage" in launchRecord(worktreeOf(f)));
  answeringClaude(f);
  const result = implementAt(f, ["--fresh", "--provider", "claude"]);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(claudeCalls(f), 1);
  assert.equal(launchRecord(worktreeOf(f)).provider, "claude");
  assert.ok(!("thread_usage" in launchRecord(worktreeOf(f))));
});

test("a launch.json with implement.session_id and no provider is treated as claude, so --provider codex stops with provider-mismatch", () => {
  const f = prepared();
  answeringClaude(f);
  assert.equal(implementAt(f).status, 0);
  const path = launchPathOf(f);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  delete stored.provider;
  writeFileSync(path, JSON.stringify(stored));
  assertStopped(run(f, ["review", "--worktree", worktreeOf(f), "--provider", "codex"]), "provider-mismatch");
});

test("a launch.ts that ended leaving a codex group running makes the next action stop with child-left-running naming codex", () => {
  const f = codexImplemented();
  const left = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
  try {
    const pid = spawnSync("true").pid as number;
    mkdirSync(holdersOf(f), { recursive: true });
    writeFileSync(holderFile(f, pid), JSON.stringify({ pid, action: "implement", at: "2026-12-03T00:00:00.000Z" }));
    writeFileSync(holderFile(f, pid, ".children"), JSON.stringify([left.pid]));
    const out = assertStopped(run(f, ["agree", "--worktree", worktreeOf(f)]), "child-left-running");
    assert.match(String(out.detail), /ended and left codex running on /);
    for (const phrase of ["A codex that launch.ts ended", "end each group that is codex", "no process in those groups is codex."]) {
      assert.ok(String(out.detail).includes(phrase), phrase);
    }
    assert.deepEqual((out.holder as Record<string, unknown>).children, [left.pid]);
  } finally {
    left.kill("SIGKILL");
  }
});

test("a worktree recorded as claude keeps starting claude while CODEX_THREAD_ID is set and no --provider is given", () => {
  const f = prepared();
  answeringClaude(f);
  assert.equal(implementAt(f).status, 0);
  fakeCodex(f, {});
  const result = run(f, ["review", "--worktree", worktreeOf(f)], { CODEX_THREAD_ID: "parent-thread" });
  assert.ok(claudeCalls(f) > 1, result.stdout);
  assert.deepEqual(codexCalls(f), []);
});

test("launch.ts passes -m to codex only when --model is given", () => {
  const plain = prepared();
  fakeCodex(plain, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(plain, ["--provider", "codex"]).status, 0);
  assert.ok(!codexCalls(plain)[0].args.includes("-m"));
  assert.ok(!codexCalls(plain)[0].args.includes("opus"));

  const given = prepared();
  fakeCodex(given, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(given, ["--provider", "codex", "--model", "gpt-5.5"]).status, 0);
  const { args } = codexCalls(given)[0];
  assert.equal(args[args.indexOf("-m") + 1], "gpt-5.5");
});

test("after launch.ts is ended by SIGTERM while both review codex runs wait, its TMPDIR holds no launch-codex-schema- directory, its scratch parent holds no launch-review- directory, and both codex runs end", async () => {
  const f = codexImplemented();
  const temp = join(f.root, "launch-tmp");
  mkdirSync(temp);
  fakeCodex(f, { self: [{ thread: "t-self", hang: true }], independent: [{ thread: "t-ind", hang: true }] });
  const child = spawn(SCRIPT, ["review", "--worktree", worktreeOf(f)], { stdio: ["ignore", "ignore", "ignore"], env: launchEnvOf(f, { TMPDIR: temp }) });
  const closed = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
  const schemaDirs = () => readdirSync(temp).filter((name) => name.startsWith("launch-codex-schema-"));
  const scratchDirs = () => readdirSync(scratchParentOf(f)).filter((name) => name.startsWith("launch-review-"));
  try {
    assert.ok(await waitFor(() => hangingPids(f).length === 2, 20_000), "both review codex runs started");
    assert.equal(schemaDirs().length, 2, "the schema directory of each review exists before the signal");
    assert.equal(scratchDirs().length, 2, "the scratch directory of each review exists before the signal");
    child.kill("SIGTERM");
    assert.equal(await closed, 143);
    assert.deepEqual(schemaDirs(), []);
    assert.deepEqual(scratchDirs(), []);
    assert.ok(await waitFor(() => !hangingPids(f).some(isAlive), 5_000), "both codex runs end within 5 seconds");
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    endHanging(f);
  }
});

for (const grandchild of [false, true]) {
  const name = "when launch.json cannot be written at thread.started, implement ends codex within 5 seconds and stops with child-failed, exiting 1";
  test(grandchild ? `${name} and its detached grandchild ends` : name, { timeout: 60_000 }, async (context) => {
    if (grandchild && skipIfPsUnavailable(context)) return;
    const f = prepared();
    fakeCodex(f, { implement: [{ breakLaunch: launchPathOf(f), thread: "t-lost", hang: true, grandchild }] });
    const child = spawn(SCRIPT, ["implement", "--worktree", worktreeOf(f), "--provider", "codex"], { stdio: ["ignore", "pipe", "ignore"], env: launchEnvOf(f) });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    const closed = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
    try {
      assert.ok(await waitFor(() => hangingPids(f).length === 1, 20_000), "codex started and printed its pid");
      assert.ok(await waitFor(() => !hangingPids(f).some(isAlive), 5_000), "the codex launch.ts started ends within 5 seconds");
      if (grandchild) await assertGrandchildEnded(join(f.logs, "grandchild"));
      assert.equal(await waitForChildExit(closed, "launch.ts"), 1);
      const out = JSON.parse(stdout.trim()) as Record<string, unknown>;
      assert.equal(out.reason, "child-failed");
      assert.match(String(out.detail), /could not write the thread id t-lost to launch\.json/);
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      endHanging(f);
      if (grandchild) cleanGrandchild(join(f.logs, "grandchild"));
    }
  });
}

test("on a worktree whose launch.json records codex, holder-unreadable names codex and not claude as the process to look for", () => {
  const f = codexImplemented();
  mkdirSync(holdersOf(f), { recursive: true });
  const pid = spawnSync("true").pid as number;
  writeFileSync(holderFile(f, pid), "not json");
  const out = assertStopped(run(f, ["agree", "--worktree", worktreeOf(f)]), "holder-unreadable");
  assert.ok(String(out.detail).includes("no launch.ts and no codex it started"), String(out.detail));
  assert.ok(!String(out.detail).includes("no claude it started"), String(out.detail));
});
