/// <reference types="node" />
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
} from "./_launch-fixture.ts";

import { assertGrandchildEnded, cleanGrandchild, isAlive, skipIfPsUnavailable, waitForChildExit } from "./_session-fixture.ts";

removeCreatedRootsAfterAll();

interface AgyTurn {
  conv?: string;
  response?: string | Record<string, unknown>;
  change?: boolean;
  status?: string;
  error?: string;
  notFound?: string;
  noResult?: boolean;
  hang?: boolean;
  grandchild?: boolean;
  breakLaunch?: string;
  exit?: number;
  stderr?: string;
}

type AgyPlan = Record<string, AgyTurn[]>;

const USAGE = { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 };

type Usage = typeof USAGE;

const AGY_ENV = { ANTIGRAVITY_CONVERSATION_ID: "parent-conversation", ANTIGRAVITY_AGENT: "1" };

function fakeAgy(f: Fixture, plan: AgyPlan): void {
  writeFileSync(join(f.logs, "agy-plan.json"), JSON.stringify(plan));
  writeFileSync(
    join(f.bin, "agy"),
    `#!/usr/bin/env bun
const fs = require("node:fs");
const logs = process.env.LOGS;
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const prompt = JSON.parse(fs.readFileSync(0, "utf8").trim()).message.content;
const resumed = flag("--conversation");
const schema = flag("--json-schema");
const role = resumed === null ? (schema === null ? "implement" : "independent") : schema === null ? "resume" : prompt.startsWith("Your ") ? "again:" + resumed : "self";
const log = logs + "/agy-calls";
const index = (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\\n") : []).filter((line) => line.startsWith(role + " ")).length;
const turn = (JSON.parse(fs.readFileSync(logs + "/agy-plan.json", "utf8"))[role] || [])[index] || {};
let n = 1;
for (;;) {
  try {
    fs.closeSync(fs.openSync(logs + "/agy-n-" + n, "wx"));
    break;
  } catch {
    n += 1;
  }
}
const conv = resumed ?? turn.conv;
const totalFile = (id) => logs + "/agy-conversation-" + id + ".json";
const lost = turn.notFound !== undefined;
const own = lost ? { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } : Object.fromEntries(Object.entries(${JSON.stringify(USAGE)}).map(([key, value]) => [key, value * n]));
const earlier = resumed !== null && fs.existsSync(totalFile(resumed)) ? JSON.parse(fs.readFileSync(totalFile(resumed), "utf8")) : {};
const total = Object.fromEntries(Object.entries(own).map(([key, value]) => [key, (earlier[key] || 0) + value]));
if (conv && !lost) fs.writeFileSync(totalFile(conv), JSON.stringify(total));
fs.appendFileSync(log, role + " " + JSON.stringify({ args, prompt, conv: conv ?? null, n, own, total, env: { ANTIGRAVITY_CONVERSATION_ID: process.env.ANTIGRAVITY_CONVERSATION_ID ?? null } }) + "\\n");
const say = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
if (turn.hang) fs.appendFileSync(logs + "/agy-hanging", process.pid + "\\n");
if (turn.grandchild) {
  const grandchild = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });
  fs.writeFileSync(logs + "/grandchild-" + role, String(grandchild.pid));
}
if (turn.breakLaunch) {
  fs.rmSync(turn.breakLaunch);
  fs.mkdirSync(turn.breakLaunch);
}
if (conv && !lost) say({ event: "init", conversation_id: conv, model: "fake" });
if (turn.hang) {
  const until = Date.now() + 30000;
  while (Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  process.exit(4);
}
if (turn.change) fs.appendFileSync("CHANGE.md", role + " " + index + "\\n");
const structured = typeof turn.response === "object" ? turn.response : null;
const response = typeof turn.response === "string" ? turn.response : structured === null ? "" : JSON.stringify(structured);
const usage = { input_tokens: total.input_tokens, output_tokens: total.output_tokens, thinking_tokens: 1, cache_read_tokens: total.cached_input_tokens, total_tokens: total.input_tokens + total.output_tokens };
const missing = lost ? 'conversation "' + turn.notFound + '" not found' : undefined;
const status = lost ? "ERROR" : turn.status || "SUCCESS";
const error = missing ?? turn.error;
const result = { status, ...(conv && !lost ? { conversation_id: conv } : {}), response, usage, ...(error === undefined ? {} : { error }), ...(schema !== null && structured !== null ? { structured_output: structured, json_schema: JSON.parse(schema) } : {}) };
if (!turn.noResult) say({ event: "result", result });
if (error !== undefined) process.stderr.write("error: " + error + "\\n");
if (turn.stderr) process.stderr.write(turn.stderr);
process.exit(turn.exit || 0);
`,
    { mode: 0o755 },
  );
}

interface AgyCall {
  role: string;
  args: string[];
  prompt: string;
  conv: string | null;
  n: number;
  own: Usage;
  total: Usage;
  env: Record<string, unknown>;
}

const agyCalls = (f: Fixture): AgyCall[] =>
  existsSync(join(f.logs, "agy-calls"))
    ? readFileSync(join(f.logs, "agy-calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => ({ role: line.slice(0, line.indexOf(" ")), ...JSON.parse(line.slice(line.indexOf(" ") + 1)) }))
    : [];

const callsAs = (f: Fixture, role: string): AgyCall[] => agyCalls(f).filter((call) => call.role === role);

const sumOf = (usages: Usage[]): Usage =>
  usages.reduce(
    (sum, usage) => ({
      input_tokens: sum.input_tokens + usage.input_tokens,
      cached_input_tokens: sum.cached_input_tokens + usage.cached_input_tokens,
      output_tokens: sum.output_tokens + usage.output_tokens,
    }),
    { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 },
  );

function refusing(f: Fixture, name: "claude" | "codex"): void {
  writeFileSync(join(f.bin, name), `#!/bin/sh\necho called >> "$LOGS/${name}-calls"\nexit 9\n`, { mode: 0o755 });
}

function answeringClaude(f: Fixture): void {
  writeFileSync(
    join(f.bin, "claude"),
    `#!/bin/sh\necho called >> "$LOGS/claude-calls"\ncat > /dev/null\necho change >> CHANGE.md\necho '{"type":"result","session_id":"s-1","result":"finished","total_cost_usd":0.5,"duration_ms":1200}'\n`,
    { mode: 0o755 },
  );
}

const callCount = (f: Fixture, name: "claude" | "codex"): number =>
  existsSync(join(f.logs, `${name}-calls`)) ? readFileSync(join(f.logs, `${name}-calls`), "utf8").split("\n").filter(Boolean).length : 0;

const implementAt = (f: Fixture, args: string[] = [], env: Record<string, string> = {}) => run(f, ["implement", "--worktree", worktreeOf(f), ...args], env);

const launchEnvOf = (f: Fixture, extra: Record<string, string> = {}) =>
  isolatedEnv({ PATH: `${f.bin}:${process.env.PATH}`, LOGS: f.logs, NODE: process.execPath, LAUNCH_CAPTURE_ADAPTER: join(f.bin, FAKE_ADAPTER), ...extra });

const hangingPids = (f: Fixture): number[] => {
  const file = join(f.logs, "agy-hanging");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number) : [];
};

const endHanging = (f: Fixture): void => {
  for (const pid of hangingPids(f)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
};

const IMPLEMENTED: AgyTurn = { conv: "c-impl", change: true, response: "implemented the change" };

const findingsOf = (findings: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ findings, verified: "checked", ...PUBLISHED, ...extra });

const REQUIRED = { ...QUOTED, location: "a.ts:1", condition: "c1", problem: "p1", action: "a1" };

const PREVIOUS_FIXED = [{ key: "1-independent-1", state: "fixed", reason: "seen fixed" }];

const agyImplemented = (): Fixture => {
  const f = prepared();
  refusing(f, "claude");
  refusing(f, "codex");
  fakeAgy(f, { implement: [IMPLEMENTED] });
  const result = implementAt(f, ["--provider", "agy"]);
  assert.equal(result.status, 0, result.stdout);
  rmSync(join(f.logs, "agy-calls"));
  return f;
};

type Stored = Record<string, unknown> & {
  implement: Record<string, unknown>;
  thread_usage: Record<string, Usage>;
  reviews: Record<string, Record<string, unknown>>[];
  repairs: Record<string, unknown>[];
  continues: Record<string, unknown>[];
  rereads: Record<string, unknown>[];
};

const storedOf = (f: Fixture): Stored => launchRecord(worktreeOf(f)) as Stored;

const editLaunch = (f: Fixture, edit: (stored: Stored) => void): void => {
  const stored = JSON.parse(readFileSync(launchPathOf(f), "utf8")) as Stored;
  edit(stored);
  writeFileSync(launchPathOf(f), JSON.stringify(stored));
};

test("implement starts agy when ANTIGRAVITY_CONVERSATION_ID is set and no --provider is given, records agy, and passes the parent ANTIGRAVITY_* variables through", () => {
  const f = prepared();
  refusing(f, "claude");
  refusing(f, "codex");
  fakeAgy(f, { implement: [IMPLEMENTED] });
  const result = implementAt(f, [], AGY_ENV);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(agyCalls(f).map(({ role }) => role), ["implement"]);
  assert.equal(agyCalls(f)[0].env.ANTIGRAVITY_CONVERSATION_ID, "parent-conversation");
  assert.equal(callCount(f, "claude"), 0);
  assert.equal(callCount(f, "codex"), 0);
  assert.equal(storedOf(f).provider, "agy");
  assert.equal(implementRecordOf(f).session_id, "c-impl");
  assert.equal(implementRecordOf(f).reply, "implemented the change");
  const out = outputOf(result);
  assert.deepEqual(out.usage, USAGE);
  assert.ok(!("cost_usd" in out));
  assert.equal(typeof out.duration_ms, "number");
});

test("CODEX_THREAD_ID takes precedence over ANTIGRAVITY_CONVERSATION_ID when no --provider is given", () => {
  const f = prepared();
  refusing(f, "claude");
  refusing(f, "codex");
  fakeAgy(f, { implement: [IMPLEMENTED] });
  assertStopped(implementAt(f, [], { ...AGY_ENV, CODEX_THREAD_ID: "parent-thread" }), "child-failed");
  assert.equal(callCount(f, "codex"), 1);
  assert.deepEqual(agyCalls(f), []);
  assert.equal(storedOf(f).provider, "codex");
});

test("--provider overrides ANTIGRAVITY_CONVERSATION_ID and CODEX_THREAD_ID in both directions", () => {
  const toClaude = prepared();
  answeringClaude(toClaude);
  fakeAgy(toClaude, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(toClaude, ["--provider", "claude"], AGY_ENV).status, 0);
  assert.equal(callCount(toClaude, "claude"), 1);
  assert.deepEqual(agyCalls(toClaude), []);
  assert.equal(storedOf(toClaude).provider, "claude");

  const toAgy = prepared();
  refusing(toAgy, "claude");
  refusing(toAgy, "codex");
  fakeAgy(toAgy, { implement: [IMPLEMENTED] });
  assert.equal(implementAt(toAgy, ["--provider", "agy"], { CODEX_THREAD_ID: "parent-thread" }).status, 0);
  assert.equal(callCount(toAgy, "codex"), 0);
  assert.deepEqual(agyCalls(toAgy).map(({ role }) => role), ["implement"]);
  assert.equal(storedOf(toAgy).provider, "agy");
});

test("a --provider value that differs from agy only in case or spelling prints the usage naming agy and exits 2", () => {
  const f = prepared();
  for (const value of ["Agy", "antigravity"]) {
    const result = run(f, ["run", "--worktree", worktreeOf(f), "--provider", value]);
    assert.equal(result.status, 2, value);
    assert.equal(result.stdout, "", value);
    assert.ok(result.stderr.includes("[--provider claude|codex|agy]"), result.stderr);
  }
});

for (const legacy of [false, true]) {
  const name = legacy ? "a launch.json with implement.session_id and no provider" : "a worktree recorded as claude";
  test(`${name} keeps starting claude under ANTIGRAVITY_CONVERSATION_ID, and --provider agy stops with provider-mismatch`, () => {
    const f = prepared();
    answeringClaude(f);
    assert.equal(implementAt(f).status, 0);
    if (legacy) {
      editLaunch(f, (stored) => {
        delete stored.provider;
      });
    }
    fakeAgy(f, {});
    const before = callCount(f, "claude");
    run(f, ["review", "--worktree", worktreeOf(f)], AGY_ENV);
    assert.ok(callCount(f, "claude") > before);
    const out = assertStopped(run(f, ["review", "--worktree", worktreeOf(f), "--provider", "agy"], AGY_ENV), "provider-mismatch");
    assert.match(String(out.detail), /claude/);
    assert.match(String(out.detail), /agy/);
    assert.deepEqual(agyCalls(f), []);
  });
}

test("a run that implements, reviews, repairs, and reviews again with agy totals exactly the own usage of every agy call, with the self review sharing the implementing conversation", () => {
  const f = prepared();
  refusing(f, "claude");
  refusing(f, "codex");
  fakeAgy(f, {
    implement: [IMPLEMENTED],
    self: [{ response: findingsOf([]) }, { response: findingsOf([], { previous: PREVIOUS_FIXED }) }],
    independent: [{ conv: "c-ind-1", response: findingsOf([REQUIRED]) }, { conv: "c-ind-2", response: findingsOf([], { previous: PREVIOUS_FIXED }) }],
    resume: [{ change: true, response: "repaired" }],
  });
  const result = run(f, ["run", "--worktree", worktreeOf(f)], AGY_ENV);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const out = outputOf(result) as Record<string, unknown> & { steps: Record<string, unknown>[] };
  assert.deepEqual(out.steps.map(({ action }) => action), ["implement", "review", "repair", "review"]);
  assert.equal(out.verdict, "accepted");
  assert.equal(out.provider, "agy");
  assert.equal(out.cost_usd, 0);
  const calls = agyCalls(f);
  assert.equal(calls.length, 6);
  assert.deepEqual(out.usage, sumOf(calls.map(({ own }) => own)));
  const [implementCall] = callsAs(f, "implement");
  const selves = callsAs(f, "self");
  const independents = callsAs(f, "independent");
  const [repairCall] = callsAs(f, "resume");
  for (const self of selves) {
    assert.equal(self.conv, "c-impl");
    assert.equal(self.args[self.args.indexOf("--conversation") + 1], "c-impl");
  }
  assert.equal(repairCall.args[repairCall.args.indexOf("--conversation") + 1], "c-impl");
  assert.deepEqual(out.steps[0].usage, implementCall.own);
  assert.deepEqual(out.steps[1].usage, sumOf([selves[0].own, independents[0].own]));
  assert.deepEqual(out.steps[2].usage, repairCall.own);
  assert.deepEqual(out.steps[3].usage, sumOf([selves[1].own, independents[1].own]));
  for (const index of [0, 2]) assert.equal(typeof out.steps[index].duration_ms, "number");
  for (const step of out.steps) assert.ok(!("cost_usd" in step), JSON.stringify(step));
  const progress = result.stderr.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(progress.length, 4);
  assert.deepEqual(progress[progress.length - 1].total_usage, out.usage);
  assert.deepEqual(progress[0].total_usage, implementCall.own);
  const stored = storedOf(f);
  assert.equal(stored.provider, "agy");
  assert.deepEqual(stored.implement.usage, implementCall.own);
  assert.deepEqual(stored.repairs[0].usage, repairCall.own);
  assert.deepEqual(stored.repairs[0].thread_usage, repairCall.total);
  assert.deepEqual(stored.reviews[0].self.usage, selves[0].own);
  assert.equal(stored.reviews[0].self.session_id, "c-impl");
  assert.deepEqual(stored.reviews[1].self.thread_usage, selves[1].total);
  assert.deepEqual(stored.thread_usage["c-impl"], selves[1].total);
  assert.deepEqual(stored.thread_usage["c-ind-2"], independents[1].total);
});

test("a self review and an independent review asked once more each count both of their calls, and the next repair subtracts the self review from the shared conversation", () => {
  const f = agyImplemented();
  fakeAgy(f, {
    self: [{ response: "prose, not JSON" }],
    "again:c-impl": [{ response: findingsOf([]) }],
    independent: [{ conv: "c-ind", response: "prose, not JSON" }],
    "again:c-ind": [{ response: findingsOf([REQUIRED]) }],
    resume: [{ change: true, response: "repaired" }],
  });
  const result = run(f, ["review", "--worktree", worktreeOf(f)]);
  assert.equal(result.status, 0, result.stdout);
  const out = outputOf(result) as Record<string, unknown> & { reviews: Record<string, Record<string, unknown>> };
  assert.equal(out.verdict, "rejected");
  const [self] = callsAs(f, "self");
  const [selfAgain] = callsAs(f, "again:c-impl");
  const [independent] = callsAs(f, "independent");
  const [independentAgain] = callsAs(f, "again:c-ind");
  assert.ok(selfAgain.args.includes("--json-schema"));
  assert.deepEqual(out.reviews.self.usage, sumOf([self.own, selfAgain.own]));
  assert.deepEqual(out.reviews.independent.usage, sumOf([independent.own, independentAgain.own]));
  assert.ok(!("thread_usage" in out.reviews.self));
  const stored = storedOf(f);
  assert.deepEqual(stored.thread_usage["c-impl"], selfAgain.total);
  assert.deepEqual(stored.thread_usage["c-ind"], independentAgain.total);

  const repaired = run(f, ["repair", "--worktree", worktreeOf(f)]);
  assert.equal(repaired.status, 0, repaired.stdout);
  const [repairCall] = callsAs(f, "resume");
  assert.deepEqual(repairCall.total, sumOf([USAGE, self.own, selfAgain.own, repairCall.own]));
  assert.deepEqual(outputOf(repaired).usage, repairCall.own);
});

test("a run whose review has a readable self side and an agy independent side that ends with status ERROR stops with review-failed and counts only the self call", () => {
  const f = agyImplemented();
  fakeAgy(f, {
    self: [{ response: findingsOf([]) }],
    independent: [{ conv: "c-ind", status: "ERROR", error: "quota exhausted" }],
  });
  const out = assertStopped(run(f, ["run", "--worktree", worktreeOf(f)]), "review-failed") as Record<string, unknown> & { steps: Record<string, unknown>[] };
  assert.match(String(out.detail), /agy/);
  assert.match(String(out.detail), /quota exhausted/);
  const [self] = callsAs(f, "self");
  assert.deepEqual(out.steps.map(({ action }) => action), ["review"]);
  assert.deepEqual(out.steps[0].usage, self.own);
  assert.deepEqual(out.usage, self.own);
  const stored = storedOf(f);
  assert.deepEqual(stored.thread_usage["c-impl"], self.total);
  assert.ok(!("c-ind" in stored.thread_usage));
});

test("continue after an agy implement that stopped with not-done counts only its own call and records the conversation total", () => {
  const f = prepared();
  fakeAgy(f, { implement: [{ conv: "c-impl", response: "nothing changed" }], resume: [{ change: true, response: "continued" }] });
  assertStopped(implementAt(f, ["--provider", "agy"]), "not-done");
  const result = run(f, ["continue", "--worktree", worktreeOf(f)]);
  assert.equal(result.status, 0, result.stdout);
  const [implementCall] = callsAs(f, "implement");
  const [continueCall] = callsAs(f, "resume");
  assert.deepEqual(outputOf(result).usage, continueCall.own);
  const stored = storedOf(f);
  assert.deepEqual(stored.implement.usage, implementCall.own);
  assert.deepEqual(stored.continues[0].usage, continueCall.own);
  assert.deepEqual(stored.continues[0].thread_usage, continueCall.total);
  assert.deepEqual(stored.thread_usage["c-impl"], continueCall.total);
});

test("a component of the agy total that is below the recorded total of the conversation counts as 0", () => {
  const f = agyImplemented();
  fakeAgy(f, {
    self: [{ response: findingsOf([]) }],
    independent: [{ conv: "c-ind", response: findingsOf([REQUIRED]) }],
    resume: [{ change: true, response: "repaired" }],
  });
  assert.equal(run(f, ["review", "--worktree", worktreeOf(f)]).status, 0);
  editLaunch(f, (stored) => {
    stored.thread_usage["c-impl"].output_tokens = 1_000_000;
  });
  const result = run(f, ["repair", "--worktree", worktreeOf(f)]);
  assert.equal(result.status, 0, result.stdout);
  const [repairCall] = callsAs(f, "resume");
  assert.deepEqual(outputOf(result).usage, { ...repairCall.own, output_tokens: 0 });
});

test("after an agy reread stops with commit-failed, the reread of the next run counts only its own call", () => {
  const f = agreedAfterChange(agyImplemented);
  fakeAgy(f, { resume: [{ change: true, response: "reread once" }] });
  const hook = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit"], { cwd: worktreeOf(f), encoding: "utf8" }).stdout.trim();
  writeFileSync(hook, "#!/bin/sh\necho rejected by the hook >&2\nexit 1\n", { mode: 0o755 });
  const first = assertStopped(run(f, ["run", "--worktree", worktreeOf(f)]), "commit-failed") as Record<string, unknown> & { steps: Record<string, unknown>[] };
  assert.deepEqual(first.steps.map(({ action }) => action), ["reread"]);
  assert.ok(!("rereads" in storedOf(f)));
  rmSync(hook);
  fakeAgy(f, { resume: [{ change: true, response: "reread twice" }], self: [{ response: findingsOf([]) }], independent: [{ conv: "c-ind", response: findingsOf([]) }] });
  rmSync(join(f.logs, "agy-calls"));
  const second = run(f, ["run", "--worktree", worktreeOf(f)]);
  const out = outputOf(second) as Record<string, unknown> & { steps: Record<string, unknown>[] };
  assert.equal(out.steps[0].action, "reread", second.stdout);
  const [rereadCall] = callsAs(f, "resume");
  assert.deepEqual(out.steps[0].usage, rereadCall.own);
  assert.deepEqual(storedOf(f).rereads[0].thread_usage, rereadCall.total);
});

for (const grandchild of [false, true]) {
  const name = "after launch.ts is ended by SIGTERM while agy runs past init, launch.json holds the conversation id and the next implement resumes it";
  test(grandchild ? `${name} and its detached grandchild ends` : name, { timeout: 60_000 }, async (context) => {
    if (grandchild && skipIfPsUnavailable(context)) return;
    const f = prepared();
    fakeAgy(f, { implement: [{ conv: "c-held", hang: true, grandchild }], resume: [{ change: true, response: "resumed" }] });
    const child = spawn(SCRIPT, ["implement", "--worktree", worktreeOf(f), "--provider", "agy"], { stdio: ["ignore", "ignore", "ignore"], env: launchEnvOf(f) });
    const closed = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
    try {
      const recorded = () => hangingPids(f).length === 1 && implementRecordOf(f).session_id === "c-held";
      assert.ok(await waitFor(recorded, 20_000), "launch.json holds the conversation id while agy still runs");
      child.kill("SIGTERM");
      assert.equal(await waitForChildExit(closed, "launch.ts"), 143);
      if (grandchild) await assertGrandchildEnded(join(f.logs, "grandchild-implement"));
      assert.ok(await waitFor(() => !hangingPids(f).some(isAlive), 5_000), "the agy launch.ts started ends within 5 seconds");
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      endHanging(f);
      if (grandchild) cleanGrandchild(join(f.logs, "grandchild-implement"));
    }
    assert.ok(!("thread_usage" in storedOf(f)));
    const result = implementAt(f);
    assert.equal(result.status, 0, result.stdout);
    assert.equal(outputOf(result).resumed, true);
    const [resumed] = callsAs(f, "resume");
    assert.equal(resumed.args[resumed.args.indexOf("--conversation") + 1], "c-held");
    assert.deepEqual(outputOf(result).usage, resumed.total);
  });
}

test("after launch.ts is ended by SIGTERM while both review agy runs wait, both agy runs and their detached grandchildren end", { timeout: 60_000 }, async (context) => {
  if (skipIfPsUnavailable(context)) return;
  const f = agyImplemented();
  fakeAgy(f, { self: [{ hang: true, grandchild: true }], independent: [{ conv: "c-ind", hang: true, grandchild: true }] });
  const child = spawn(SCRIPT, ["review", "--worktree", worktreeOf(f)], { stdio: ["ignore", "ignore", "ignore"], env: launchEnvOf(f) });
  const closed = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
  const grandchildren = ["self", "independent"].map((role) => join(f.logs, `grandchild-${role}`));
  try {
    assert.ok(await waitFor(() => hangingPids(f).length === 2 && grandchildren.every((file) => existsSync(file)), 20_000), "both review agy runs started");
    child.kill("SIGTERM");
    assert.equal(await waitForChildExit(closed, "launch.ts"), 143);
    assert.ok(await waitFor(() => !hangingPids(f).some(isAlive), 5_000), "both agy runs end within 5 seconds");
    for (const file of grandchildren) await assertGrandchildEnded(file);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    endHanging(f);
    for (const file of grandchildren) cleanGrandchild(file);
  }
});

for (const [label, lost] of [
  ["exits 0 with status ERROR", { notFound: "c-gone" }],
  ["prints no result event and says so on stderr", { notFound: "c-gone", noResult: true, exit: 1 }],
] as const) {
  test(`after a resume that ${label} for conversation "<the recorded id>" not found, implement starts a new agy conversation`, () => {
    const f = prepared();
    fakeAgy(f, { implement: [{ conv: "c-gone", exit: 3 }, { conv: "c-new", change: true, response: "started again" }], resume: [lost] });
    assertStopped(implementAt(f, ["--provider", "agy"]), "child-failed");
    assert.equal(implementRecordOf(f).session_id, "c-gone");
    const result = implementAt(f);
    assert.equal(result.status, 0, result.stdout);
    assert.ok(!("resumed" in outputOf(result)));
    assert.deepEqual(agyCalls(f).map(({ role }) => role), ["implement", "resume", "implement"]);
    assert.equal(implementRecordOf(f).session_id, "c-new");
    assert.equal(storedOf(f).provider, "agy");
    const [, second] = callsAs(f, "implement");
    assert.deepEqual(storedOf(f).thread_usage["c-new"], second.total);
    assert.deepEqual(outputOf(result).usage, second.own);
  });
}

test("a resume that exits 0 with status ERROR for another reason, or for another conversation id, stops with child-failed naming agy and starts no new conversation", () => {
  for (const turn of [
    { status: "ERROR", error: "invalid model selection gemini-0" },
    { notFound: "c-other" },
  ]) {
    const f = prepared();
    fakeAgy(f, { implement: [{ conv: "c-gone", exit: 3 }], resume: [turn] });
    assertStopped(implementAt(f, ["--provider", "agy"]), "child-failed");
    const recorded = storedOf(f).thread_usage["c-gone"];
    const out = assertStopped(implementAt(f), "child-failed");
    assert.match(String(out.detail), /agy/, JSON.stringify(turn));
    assert.match(String(out.detail), /ERROR/, JSON.stringify(turn));
    assert.deepEqual(agyCalls(f).map(({ role }) => role), ["implement", "resume"], JSON.stringify(turn));
    assert.equal(implementRecordOf(f).session_id, "c-gone");
    assert.deepEqual(storedOf(f).thread_usage["c-gone"], recorded, JSON.stringify(turn));
    assert.deepEqual(recorded, callsAs(f, "implement")[0].total, JSON.stringify(turn));
  }
});

test("a resume that ends with status SUCCESS is kept even when its stderr mentions the recorded conversation as not found", () => {
  const f = prepared();
  fakeAgy(f, {
    implement: [{ conv: "c-kept", exit: 3 }],
    resume: [{ change: true, response: "resumed", stderr: 'error: conversation "c-kept" not found\n' }],
  });
  assertStopped(implementAt(f, ["--provider", "agy"]), "child-failed");
  const result = implementAt(f);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(outputOf(result).resumed, true);
  assert.deepEqual(agyCalls(f).map(({ role }) => role), ["implement", "resume"]);
  assert.equal(implementRecordOf(f).session_id, "c-kept");
});

for (const grandchild of [false, true]) {
  const name = "when launch.json cannot be written at init, implement ends agy within 5 seconds and stops with child-failed, exiting 1";
  test(grandchild ? `${name} and its detached grandchild ends` : name, { timeout: 60_000 }, async (context) => {
    if (grandchild && skipIfPsUnavailable(context)) return;
    const f = prepared();
    fakeAgy(f, { implement: [{ breakLaunch: launchPathOf(f), conv: "c-lost", hang: true, grandchild }] });
    const child = spawn(SCRIPT, ["implement", "--worktree", worktreeOf(f), "--provider", "agy"], { stdio: ["ignore", "pipe", "ignore"], env: launchEnvOf(f) });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    const closed = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
    try {
      assert.ok(await waitFor(() => hangingPids(f).length === 1, 20_000), "agy started and printed its pid");
      assert.ok(await waitFor(() => !hangingPids(f).some(isAlive), 5_000), "the agy launch.ts started ends within 5 seconds");
      if (grandchild) await assertGrandchildEnded(join(f.logs, "grandchild-implement"));
      assert.equal(await waitForChildExit(closed, "launch.ts"), 1);
      const out = JSON.parse(stdout.trim()) as Record<string, unknown>;
      assert.equal(out.reason, "child-failed");
      assert.match(String(out.detail), /could not write the conversation id c-lost to launch\.json/);
      assert.match(String(out.detail), /launch\.ts ended agy/);
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL");
      endHanging(f);
      if (grandchild) cleanGrandchild(join(f.logs, "grandchild-implement"));
    }
  });
}

test("a --provider that differs from the recorded agy stops with provider-mismatch naming both, without starting a child", () => {
  const f = agyImplemented();
  fakeAgy(f, {});
  for (const action of ["implement", "review", "repair", "reread", "continue", "run"]) {
    const out = assertStopped(run(f, [action, "--worktree", worktreeOf(f), "--provider", "codex"]), "provider-mismatch");
    assert.match(String(out.detail), /agy/, action);
    assert.match(String(out.detail), /codex/, action);
    if (action === "run") assert.equal(out.provider, "agy");
  }
  assert.equal(callCount(f, "claude"), 0);
  assert.equal(callCount(f, "codex"), 0);
  assert.deepEqual(agyCalls(f), []);
});

test("implement --fresh switches between agy and claude in both directions and records the new provider", () => {
  const f = agyImplemented();
  assert.ok("thread_usage" in storedOf(f));
  answeringClaude(f);
  const toClaude = implementAt(f, ["--fresh", "--provider", "claude"], AGY_ENV);
  assert.equal(toClaude.status, 0, toClaude.stdout);
  assert.equal(callCount(f, "claude"), 1);
  assert.equal(storedOf(f).provider, "claude");
  assert.ok(!("thread_usage" in storedOf(f)));

  fakeAgy(f, { implement: [{ conv: "c-again", change: true, response: "again" }] });
  const toAgy = implementAt(f, ["--fresh"], AGY_ENV);
  assert.equal(toAgy.status, 0, toAgy.stdout);
  assert.equal(storedOf(f).provider, "agy");
  assert.equal(implementRecordOf(f).session_id, "c-again");
});

test("a launch.ts that ended leaving an agy group running makes the next action stop with child-left-running naming agy", () => {
  const f = agyImplemented();
  const left = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
  try {
    const pid = spawnSync("true").pid as number;
    mkdirSync(holdersOf(f), { recursive: true });
    writeFileSync(holderFile(f, pid), JSON.stringify({ pid, action: "implement", at: "2026-12-08T00:00:00.000Z" }));
    writeFileSync(holderFile(f, pid, ".children"), JSON.stringify([left.pid]));
    const out = assertStopped(run(f, ["agree", "--worktree", worktreeOf(f)]), "child-left-running");
    assert.match(String(out.detail), /ended and left agy running on /);
    for (const phrase of ["A agy that launch.ts ended", "end each group that is agy", "no process in those groups is agy."]) {
      assert.ok(String(out.detail).includes(phrase), phrase);
    }
  } finally {
    left.kill("SIGKILL");
  }
});

test("on a worktree whose launch.json records agy, holder-unreadable names agy and not claude as the process to look for", () => {
  const f = agyImplemented();
  mkdirSync(holdersOf(f), { recursive: true });
  const pid = spawnSync("true").pid as number;
  writeFileSync(holderFile(f, pid), "not json");
  const out = assertStopped(run(f, ["agree", "--worktree", worktreeOf(f)]), "holder-unreadable");
  assert.ok(String(out.detail).includes("no launch.ts and no agy it started"), String(out.detail));
  assert.ok(!String(out.detail).includes("no claude it started"), String(out.detail));
});

