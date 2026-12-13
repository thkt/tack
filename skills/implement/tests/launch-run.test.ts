/// <reference types="node" />
import assert from "node:assert/strict";
import { type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  commitChange,
  commitFile,
  baseOf,
  git,
  fixture,
  fakeGh,
  fakeClaude,
  SESSION_REPLY,
  SESSION_CHANGE,
  run,
  outputOf,
  assertStopped,
  worktreeOf,
  launchPathOf,
  launchRecord,
  replaceAfterPreparation,
  shaped,
  CLEAN,
  fakeReviewer,
  implemented,
  review,
  flagValue,
  SELF_REQUIRED,
  REJECTED,
  REPAIR_REPLY,
  EDIT_FILE,
  fakeRepairer,
  repair,
  rejected,
  EARLIER_KEYS,
  judging,
  allStates,
  BOTH_OPEN,
  JUDGING_SCHEMA,
  rewriteLaunch,
  type Turn,
  type Script,
  fakeRounds,
  roundCalls,
  IMPLEMENTED,
  REPAIRED,
  runLaunch,
  prepared,
  CHANGED_BODY,
  fakeHangingClaude,
  pidsIn,
  signalWhileClaudeWaits,
  assertEndedBySignal,
  launchFile,
  agree,
  reread,
  AGREED_DIGEST,
  REREAD_REPLY,
  fakeRereader,
  agreedAfterChange,
  accepted,
  unfinished,
  NO_SESSION,
  FINISHED,
  fakeImplementer,
  implementAt,
  implementRecordOf,
  interrupted,
  interruptedId,
  holdersOf,
  recordFilesOf,
  readHolder,
  startWaiting,
  endWaiting,
  useLaunchFixture,
  FINDING,
  SCOPE_LINE,
  proofImplemented,
  type Fixture,
  type Stored,
} from "./_launch-fixture.ts";

useLaunchFixture();

const UNCHANGED: Turn = { reply: { session_id: "s-1", result: "nothing to change", total_cost_usd: 0.25, duration_ms: 900 } };

const judged = (session: string, states: Record<string, string>, findings: Record<string, unknown>[] = []): Turn => ({
  reply: judging(session, states, findings),
});

type RunOut = {
  action: string;
  ok: boolean;
  verdict: string | null;
  required: Record<string, unknown>[];
  report: Record<string, string> | null;
  rounds: number;
  steps: Record<string, unknown>[];
  provider: string;
  cost_usd: number;
  launch_file: string | null;
  reason?: string;
  detail?: string;
};

const runOut = (result: SpawnSyncReturns<string>): RunOut => outputOf(result) as unknown as RunOut;

const actionsOf = (out: RunOut): unknown[] => out.steps.map((step) => step.action);

test("run on a prepared worktree implements, reviews, and completes with accepted round 1 when both reviews find nothing", () => {
  const f = prepared();
  const implemented: Turn = { ...IMPLEMENTED, reply: { session_id: "s-1", result: "run implement reply", total_cost_usd: 0.5, duration_ms: 1200 } };
  fakeRounds(f, { implement: [implemented], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.deepEqual(
    { action: out.action, ok: out.ok, verdict: out.verdict, required: out.required, rounds: out.rounds },
    { action: "run", ok: true, verdict: "accepted", required: [], rounds: 1 },
  );
  assert.deepEqual(Object.keys(out), ["action", "ok", "verdict", "required", "report", "rounds", "steps", "provider", "cost_usd", "launch_file"]);
  assert.equal(out.provider, "claude");
  assert.equal(out.launch_file, launchPathOf(f));
  assert.equal(JSON.parse(readFileSync(String(out.launch_file), "utf8")).implement.reply, "run implement reply");
  assert.deepEqual(out.steps, [
    { action: "implement", ok: true, cost_usd: 0.5, duration_ms: 1200 },
    { action: "review", ok: true, round: 1, verdict: "accepted", required_keys: [], cost_usd: 2 },
  ]);
  assert.equal(out.cost_usd, 2.5);
  const summary = outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) }));
  assert.deepEqual(summary.recorded_runs, [{ provider: "claude", cost_usd: 2.5 }]);
  assert.equal(Object.hasOwn(JSON.parse(launchFile(f)), "recorded_runs"), false);
  assert.deepEqual(summary.verdicts, ["accepted"]);
  assert.deepEqual(summary.report, out.report);
  assert.equal(summary.capture_script, join(launchPathOf(f), "..", "capture.ts"));
});

const REJECTED_SCRIPT: Script = {
  implement: [IMPLEMENTED],
  self: [REJECTED.self as Turn],
  independent: [REJECTED.independent as Turn],
};

test("run repairs a rejected round and completes when the next review judges every finding fixed, summing the cost of each step", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    self: [REJECTED.self as Turn, judged("self-2", allStates("fixed"))],
    independent: [REJECTED.independent as Turn, judged("ind-2", allStates("fixed"))],
    repair: [REPAIRED],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.equal(out.ok, true);
  assert.equal(out.verdict, "accepted");
  assert.equal(out.rounds, 2);
  assert.deepEqual(out.steps, [
    { action: "implement", ok: true, cost_usd: 0.5, duration_ms: 1200 },
    { action: "review", ok: true, round: 1, verdict: "rejected", required_keys: EARLIER_KEYS, cost_usd: 2 },
    { action: "repair", ok: true, round: 1, changed: true, cost_usd: 0.25, duration_ms: 900 },
    { action: "review", ok: true, round: 2, verdict: "accepted", required_keys: [], cost_usd: 2 },
  ]);
  assert.equal(out.cost_usd, 0.5 + 2 + 0.25 + 2);
});

test("run writes one JSON line per action to stderr with the running total, and the last total equals the stdout cost", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    self: [REJECTED.self as Turn, judged("self-2", allStates("fixed"))],
    independent: [REJECTED.independent as Turn, judged("ind-2", allStates("fixed"))],
    repair: [REPAIRED],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  const logs = () => outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) })).latest_run as string;
  const first = logs();
  assert.equal(dirname(first), dirname(launchPathOf(f)));
  assert.match(first, /\/run-\d+-\d+-[a-zA-Z0-9]+$/);
  assert.equal(readFileSync(join(first, "progress.jsonl"), "utf8"), result.stderr);
  const again = runLaunch(f);
  assert.equal(again.status, 0);
  const second = logs();
  assert.notEqual(second, first);
  assert.equal(readFileSync(join(first, "result.json"), "utf8"), result.stdout);
  assert.equal(readFileSync(join(second, "result.json"), "utf8"), again.stdout);
  assert.equal(readFileSync(join(second, "progress.jsonl"), "utf8"), "");
  const lines = result.stderr.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  let total = 0;
  assert.deepEqual(
    lines,
    out.steps.map((step) => {
      total += step.cost_usd as number;
      return { ...step, total_cost_usd: total };
    }),
  );
  assert.equal(lines.length, 4);
  assert.equal(lines[lines.length - 1].total_cost_usd, out.cost_usd);
});

test("run stops with disagreement after one repair when the repair changes nothing and the next review keeps the finding open", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    self: [REJECTED.self as Turn, BOTH_OPEN.self as Turn],
    independent: [REJECTED.independent as Turn, BOTH_OPEN.independent as Turn],
    repair: [UNCHANGED, UNCHANGED],
  });
  const out = assertStopped(runLaunch(f), "disagreement") as unknown as RunOut;
  assert.equal(out.action, "run");
  assert.deepEqual(out.required.map((entry) => entry.key), EARLIER_KEYS);
  assert.equal(out.verdict, "rejected");
  assert.equal(out.rounds, 2);
  assert.deepEqual(actionsOf(out), ["implement", "review", "repair", "review"]);
  assert.equal(roundCalls(f).filter((call) => call.role === "repair").length, 1);
});

test("run completes when the repair changes nothing and the next review withdraws every finding", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    self: [REJECTED.self as Turn, judged("self-2", allStates("withdrawn"))],
    independent: [REJECTED.independent as Turn, judged("ind-2", allStates("withdrawn"))],
    repair: [UNCHANGED],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(actionsOf(out), ["implement", "review", "repair", "review"]);
  assert.equal(out.steps[2].changed, false);
});

test("run repairs again without stopping when the repair changes nothing and the next review withdraws the finding but reports a new one", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    self: [
      REJECTED.self as Turn,
      judged("self-2", allStates("withdrawn"), [SELF_REQUIRED]),
      judged("self-3", { "2-self-1": "fixed" }),
    ],
    independent: [
      REJECTED.independent as Turn,
      judged("ind-2", allStates("withdrawn")),
      judged("ind-3", { "2-self-1": "fixed" }),
    ],
    repair: [UNCHANGED, REPAIRED],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.deepEqual(actionsOf(out), ["implement", "review", "repair", "review", "repair", "review"]);
  assert.deepEqual(out.steps[3].required_keys, ["2-self-1"]);
  assert.equal(out.rounds, 3);
});

test("run stops with not-converging after round 3 when the same finding stays open after two repairs that changed the tree", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    self: [REJECTED.self as Turn, BOTH_OPEN.self as Turn, judged("self-3", allStates("open"))],
    independent: [REJECTED.independent as Turn, BOTH_OPEN.independent as Turn, judged("ind-3", allStates("open"))],
    repair: [REPAIRED, REPAIRED, REPAIRED],
  });
  const out = assertStopped(runLaunch(f), "not-converging") as unknown as RunOut;
  assert.deepEqual(actionsOf(out), ["implement", "review", "repair", "review", "repair", "review"]);
  assert.equal(out.rounds, 3);
  assert.deepEqual(out.required.map((entry) => entry.key), EARLIER_KEYS);
});

test("run keeps repairing while each round reports a required finding under a new key, and completes when round 4 accepts", () => {
  const f = prepared();
  const newFinding = (round: number) => ({ ...SELF_REQUIRED, condition: `c${round}` });
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    self: [
      { reply: shaped("self-1", [SELF_REQUIRED]) },
      judged("self-2", { "1-self-1": "fixed" }, [newFinding(2)]),
      judged("self-3", { "2-self-1": "fixed" }, [newFinding(3)]),
      judged("self-4", { "3-self-1": "fixed" }),
    ],
    independent: [
      { reply: shaped("ind-1") },
      judged("ind-2", { "1-self-1": "fixed" }),
      judged("ind-3", { "2-self-1": "fixed" }),
      judged("ind-4", { "3-self-1": "fixed" }),
    ],
    repair: [REPAIRED, REPAIRED, REPAIRED],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.equal(out.verdict, "accepted");
  assert.equal(out.rounds, 4);
  assert.deepEqual(
    out.steps.filter((step) => step.action === "review").map((step) => step.required_keys),
    [["1-self-1"], ["2-self-1"], ["3-self-1"], []],
  );
});

const readmeProof = (text: string): Record<string, unknown> => ({
  kind: "test",
  path: `readme-${text.replace(/\W+/g, "-")}.test.ts`,
  content: `import { expect, test } from "bun:test";\nimport { readFileSync } from "node:fs";\ntest("README mentions ${text}", () => expect(readFileSync(new URL("./README.md", import.meta.url), "utf8")).toContain("${text}"));\n`,
  rule: "",
});

const quotedCounterexample = (quote: string, text: string, condition: string): Record<string, unknown> => ({
  ...FINDING,
  quote,
  proof: readmeProof(text),
  condition,
});

test("run stops with not-settling after round 3 without repairing it when rounds 1 to 3 each report a new counterexample quoting the same line with different marks and spaces, and stops the same way again with no session", () => {
  const f = proofImplemented();
  fakeRounds(f, {
    self: [
      { reply: shaped("self-1", [quotedCounterexample(SCOPE_LINE, "repair 0", "c1")]) },
      { reply: shaped("self-2", [quotedCounterexample(`- ${SCOPE_LINE}`, "repair 1", "c2")]) },
      { reply: shaped("self-3", [quotedCounterexample(`  ${SCOPE_LINE}  `, "repair 2", "c3")]) },
    ],
    independent: [{ reply: shaped("ind-1") }, { reply: shaped("ind-2") }, { reply: shaped("ind-3") }],
    repair: [REPAIRED, REPAIRED, REPAIRED],
  });
  const out = assertStopped(runLaunch(f), "not-settling") as unknown as RunOut;
  assert.equal(
    out.detail,
    `3 review rounds reported a new required finding that quotes the specification line ${JSON.stringify(SCOPE_LINE)} with a test proof that fails on the base commit: round 1 (1-self-1), round 2 (2-self-1), round 3 (3-self-1).`,
  );
  assert.deepEqual(actionsOf(out), ["review", "repair", "review", "repair", "review"]);
  assert.deepEqual(reviewKeysOf(out), [["1-self-1"], ["2-self-1"], ["3-self-1"]]);
  assert.deepEqual(
    out.required.map((entry) => [entry.key, entry.quote, entry.basis, (entry.base as Record<string, unknown>).verdict]),
    [["3-self-1", `  ${SCOPE_LINE}  `, "quoted", "fails"]],
  );
  const calls = roundCalls(f).length;
  const again = assertStopped(runLaunch(f), "not-settling") as unknown as RunOut;
  assert.equal(again.detail, out.detail);
  assert.deepEqual(again.steps, []);
  assert.equal(roundCalls(f).length, calls);
});

const reviewKeysOf = (out: RunOut): unknown[] => out.steps.filter((step) => step.action === "review").map((step) => step.required_keys);

const LINE = SCOPE_LINE;
const OTHER_LINE = "publish_gate.ts は、関数の中の公開も止める。";
const TABLE_LINE = "| `run` | 止まる |";

type Entry = Record<string, unknown>;

const counterexample = (key: string, quote = LINE, extra: Entry = {}): Entry => ({
  key,
  side: "self",
  ...FINDING,
  reopened: [],
  basis: "quoted",
  quote,
  proof: { kind: "test", path: "p.test.ts", content: "c", rule: "" },
  current: { verdict: "fails" },
  base: { verdict: "fails" },
  ...extra,
});

const carried = (key: string, quote = LINE): Entry => counterexample(key, quote, { reopened: [{ side: "launch", reason: "still fails" }] });

const withHistory = (rounds: Entry[][], digests: (string | undefined)[] = []): Fixture => {
  const f = rejected();
  rewriteLaunch(f, (stored) => {
    const last = (stored as Stored).reviews[0];
    const reviews = rounds.map((required, index) => {
      const digest = index < digests.length ? digests[index] : last.issue_digest;
      const { issue_digest: _, ...rest } = last;
      return { ...rest, ...(digest === undefined ? {} : { issue_digest: digest }), round: index + 1, required };
    });
    return { ...stored, reviews, repairs: [] };
  });
  fakeRounds(f, { repair: [{ exit: 3 }, { exit: 3 }] });
  return f;
};

const assertRepairs = (f: Fixture): void => {
  const out = runOut(runLaunch(f));
  assert.equal(out.reason, "child-failed", JSON.stringify(out));
  assert.deepEqual(actionsOf(out), ["repair"]);
};

const settlingDetail = (line: string, hits: string): string =>
  `${hits.split(", ").length} review rounds reported a new required finding that quotes the specification line ${JSON.stringify(line)} with a test proof that fails on the base commit: ${hits}.`;

const incomparable = (key: string, reason = "no-testcase") =>
  counterexample(key, LINE, { base: { verdict: "unrunnable", reason } });

test("run returns repeated failures without a base comparison to the user before another repair", () => {
  const f = withHistory([[incomparable("a")], [incomparable("b")], [incomparable("c", "timeout")]]);
  const before = launchFile(f);
  const out = assertStopped(runLaunch(f), "not-settling", "ask");
  assert.deepEqual((out.next as { args: string[] }).args, ["resume", worktreeOf(f), "--recover", "repair"]);
  assert.match(String(out.detail), /cannot run on the base commit: round 1 \(a\), round 2 \(b\), round 3 \(c\)/);
  assert.deepEqual(out.steps, []);
  assert.equal(launchFile(f), before);

  fakeRepairer(f, REPAIR_REPLY);
  assert.equal(repair(f).status, 0);
  fakeRounds(f, { self: [judged("self-4", { c: "withdrawn" })], independent: [judged("ind-4", { c: "withdrawn" })] });
  const next = runOut(runLaunch(f));
  assert.deepEqual(actionsOf(next), ["review"]);
  assert.equal(next.verdict, "accepted");
});

test("run counts distinct rounds for each base outcome and only counts observed failures", () => {
  const first = [incomparable("a"), incomparable("b")];
  const second = [incomparable("c")];
  assertRepairs(withHistory([first, second, [counterexample("d")]]));
  assertRepairs(withHistory([first, second, [{ ...incomparable("d"), current: { verdict: "unrunnable" } }]]));
  assertRepairs(withHistory([first, second, [incomparable("d")]], ["another issue"]));
});

test("run repairs when two counterexamples quoting the same line come from only 2 rounds", () => {
  assertRepairs(withHistory([[counterexample("1-self-1")], [counterexample("2-self-1"), counterexample("2-independent-1", `- ${LINE}`)]]));
});

test("run stops with not-settling when a round quoting only another line comes between the rounds of the same line, naming the rounds of that line", () => {
  const f = withHistory([[counterexample("1-self-1")], [counterexample("2-self-1", OTHER_LINE)], [counterexample("3-self-1")], [counterexample("4-self-1")]]);
  const out = assertStopped(runLaunch(f), "not-settling") as unknown as RunOut;
  assert.equal(out.detail, settlingDetail(LINE, "round 1 (1-self-1), round 3 (3-self-1), round 4 (4-self-1)"));
  assert.deepEqual(out.required.map((entry) => entry.key), ["4-self-1"]);
});

test("run stops with not-settling when the latest round also carries an earlier finding besides the counterexample", () => {
  const f = withHistory([[counterexample("1-self-1")], [counterexample("2-self-1")], [carried("2-independent-1", OTHER_LINE), counterexample("3-self-1")]]);
  const out = assertStopped(runLaunch(f), "not-settling") as unknown as RunOut;
  assert.equal(out.detail, settlingDetail(LINE, "round 1 (1-self-1), round 2 (2-self-1), round 3 (3-self-1)"));
  assert.deepEqual(out.required.map((entry) => entry.key), ["2-independent-1", "3-self-1"]);
});

test("run stopped with not-settling on two lines at once names the line first in the latest required, with the first key of that line in each round", () => {
  const f = withHistory([
    [counterexample("1-self-1"), counterexample("1-self-2", OTHER_LINE)],
    [counterexample("2-self-1", OTHER_LINE), counterexample("2-self-2"), counterexample("2-independent-1", `- ${OTHER_LINE}`)],
    [counterexample("3-self-1", OTHER_LINE), counterexample("3-self-2")],
  ]);
  const out = assertStopped(runLaunch(f), "not-settling") as unknown as RunOut;
  assert.equal(out.detail, settlingDetail(OTHER_LINE, "round 1 (1-self-2), round 2 (2-self-1), round 3 (3-self-1)"));
});

const NOT_A_THIRD: [string, Entry][] = [
  ["quotes another line", counterexample("3-self-1", OTHER_LINE)],
  ["is carried from an earlier round", carried("3-self-1")],
  ["has an empty quote", counterexample("3-self-1", "")],
  ["is required as proven, not quoted", counterexample("3-self-1", LINE, { basis: "proven" })],
  ["has an ast-grep proof", counterexample("3-self-1", LINE, { proof: { kind: "ast-grep", path: "", content: "", rule: "r" } })],
  ["has a proof that passes on the base commit", counterexample("3-self-1", LINE, { base: { verdict: "passes" } })],
  ["has no base result", counterexample("3-self-1", LINE, { base: null })],
];

for (const [what, third] of NOT_A_THIRD) {
  test(`run repairs when the third round's finding on the same line ${what}`, () => {
    assertRepairs(withHistory([[counterexample("1-self-1")], [counterexample("2-self-1")], [third]]));
  });
}

test("run repairs when 3 rounds each report a quoted test finding failing on the base commit whose quote is blank", () => {
  assertRepairs(withHistory([[counterexample("1-self-1", " ")], [counterexample("2-self-1", " ")], [counterexample("3-self-1", " ")]]));
});

test("run repairs when a round of the same line has another Issue digest or none", () => {
  assertRepairs(withHistory([[counterexample("1-self-1")], [counterexample("2-self-1")], [counterexample("3-self-1")]], ["another body"]));
  assertRepairs(withHistory([[counterexample("1-self-1")], [counterexample("2-self-1")], [counterexample("3-self-1")]], [undefined]));
});

test("run repairs when 3 earlier rounds quote the same line but the latest round has no counterexample on it", () => {
  assertRepairs(withHistory([[counterexample("1-self-1")], [counterexample("2-self-1")], [counterexample("3-self-1")], [counterexample("4-self-1", OTHER_LINE)]]));
});

test("run compares a quoted table line after trimming only the whole line, so other spacing inside it makes another line", () => {
  const f = withHistory([[counterexample("1-self-1", TABLE_LINE)], [counterexample("2-self-1", `  ${TABLE_LINE}  `)], [counterexample("3-self-1", TABLE_LINE)]]);
  assert.equal((assertStopped(runLaunch(f), "not-settling") as unknown as RunOut).detail, settlingDetail(TABLE_LINE, "round 1 (1-self-1), round 2 (2-self-1), round 3 (3-self-1)"));
  assertRepairs(withHistory([[counterexample("1-self-1", TABLE_LINE)], [counterexample("2-self-1", TABLE_LINE)], [counterexample("3-self-1", "| `run` |  止まる |")]]));
});

test("run repairs when 4 rounds report only new required findings that quote no line in 3 rounds", () => {
  assertRepairs(
    withHistory([
      [counterexample("1-self-1")],
      [counterexample("2-self-1", OTHER_LINE)],
      [counterexample("3-self-1", TABLE_LINE)],
      [counterexample("4-self-1", "- 4 つ目の行")],
    ]),
  );
});

test("run stops with the reason and detail of an implement that fails, and implement is the last step", () => {
  const f = prepared();
  fakeRounds(f, { implement: [{ exit: 3 }, { exit: 3 }] });
  const out = assertStopped(runLaunch(f), "child-failed") as unknown as RunOut;
  assert.deepEqual(out.steps, [{ action: "implement", ok: false, reason: "child-failed" }]);
  assert.equal(out.verdict, null);
  assert.deepEqual(out.required, []);
  assert.equal(out.rounds, 0);
  assert.equal(out.cost_usd, 0);
  assert.equal(out.launch_file, launchPathOf(f));
  assert.equal(out.detail, outputOf(run(f, { action: "implement", worktree: worktreeOf(f) })).detail);
});

test("run stops with the reason and detail of a review that fails, and review is the last step", () => {
  const f = prepared();
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    self: [{ reply: shaped("self-1") }, { reply: shaped("self-1") }],
    independent: [{ reply: "not json" }, { reply: "not json" }],
  });
  const out = assertStopped(runLaunch(f), "review-failed") as unknown as RunOut;
  assert.deepEqual(out.steps[out.steps.length - 1], { action: "review", ok: false, cost_usd: 1, reason: "review-failed" });
  assert.equal(out.rounds, 0);
  assert.equal(out.detail, outputOf(review(f)).detail);
});

test("run stops with the reason and detail of a repair whose change launch.ts cannot commit, and repair is the last step", () => {
  const f = prepared();
  const hook = git(worktreeOf(f), "rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit");
  writeFileSync(hook, "#!/bin/sh\nif grep -q '^repair' README.md; then echo repair rejected >&2; exit 1; fi\n", { mode: 0o755 });
  fakeRounds(f, { ...REJECTED_SCRIPT, repair: [REPAIRED] });
  const out = assertStopped(runLaunch(f), "commit-failed") as unknown as RunOut;
  const last = out.steps[out.steps.length - 1];
  assert.deepEqual(last, { action: "repair", ok: false, round: 1, changed: true, cost_usd: 0.25, duration_ms: 900, reason: "commit-failed" });
  assert.match(String(out.detail), /repair rejected/);
  assert.equal(out.verdict, "rejected");
});

test("run on a worktree whose round 1 was rejected starts with repair", () => {
  const f = rejected();
  fakeRounds(f, {
    self: [judged("self-2", allStates("fixed"))],
    independent: [judged("ind-2", allStates("fixed"))],
    repair: [REPAIRED],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actionsOf(runOut(result)), ["repair", "review"]);
});

test("run makes its first decision from the provider record and refreshes after a step", () => {
  const f = accepted();
  const replacement = { ...launchRecord(worktreeOf(f)), reviews: [] };
  const first = replaceAfterPreparation(f, "run", replacement);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const out = runOut(first);
  assert.deepEqual(out.steps, []);
  assert.equal(out.provider, "claude");
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(launchRecord(worktreeOf(f)), replacement);

  fakeReviewer(f, CLEAN);
  const second = runLaunch(f);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.deepEqual(actionsOf(runOut(second)), ["review"]);
  assert.equal(runOut(second).verdict, "accepted");
  assert.equal((launchRecord(worktreeOf(f)) as Stored).reviews[0].verdict, "accepted");
});

test("run on an accepted worktree completes with no steps and zero cost, and starts no claude", () => {
  const f = implemented();
  fakeReviewer(f, CLEAN);
  assert.equal(review(f).status, 0);
  fakeRounds(f, {});
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.equal(out.ok, true);
  assert.equal(out.verdict, "accepted");
  assert.equal(out.rounds, 1);
  assert.deepEqual(out.steps, []);
  assert.equal(out.cost_usd, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(roundCalls(f), []);
});

test("run starts with review when the tree changed and was committed after the last review", () => {
  const f = implemented();
  fakeReviewer(f, CLEAN);
  assert.equal(review(f).status, 0);
  writeFileSync(join(worktreeOf(f), "README.md"), "edited outside run\n");
  commitChange(f);
  fakeRounds(f, { self: [{ reply: shaped("self-2") }], independent: [{ reply: shaped("ind-2") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.deepEqual(actionsOf(out), ["review"]);
  assert.equal(out.rounds, 2);
});

test("run stops with not-prepared in a worktree that prepare did not set up, and starts no claude", () => {
  const f = fixture();
  fakeRounds(f, { implement: [IMPLEMENTED] });
  const out = assertStopped(run(f, { action: "run", worktree: f.repo }), "not-prepared", "verify") as unknown as RunOut;
  assert.deepEqual(out.steps, []);
  assert.equal(out.rounds, 0);
  assert.equal(out.verdict, null);
  assert.equal(out.launch_file, join(git(f.repo, "rev-parse", "--path-format=absolute", "--git-path", "agent-gate"), "launch.json"));
  assert.ok(!existsSync(String(out.launch_file)));
  assert.deepEqual(roundCalls(f), []);
});

test("run stops with not-prepared and a null launch_file when --worktree names a path that does not exist", () => {
  const f = fixture();
  const out = assertStopped(run(f, { action: "run", worktree: join(f.root, "missing") }), "not-prepared") as unknown as RunOut;
  assert.equal(out.launch_file, null);
});

test("run stops with not-prepared and a null launch_file when --worktree names a directory outside any git work tree", () => {
  const f = fixture();
  const out = assertStopped(run(f, { action: "run", worktree: f.logs }), "not-prepared") as unknown as RunOut;
  assert.equal(out.launch_file, null);
});

const ROUND_TRIP_SCRIPT: Script = {
  ...REJECTED_SCRIPT,
  self: [REJECTED.self as Turn, judged("self-2", allStates("fixed"))],
  independent: [REJECTED.independent as Turn, judged("ind-2", allStates("fixed"))],
  repair: [REPAIRED],
};

const ROUND_TRIP_ROLES = ["implement", "independent", "independent", "repair", "self", "self"];

test("run passes --model to every claude it starts", () => {
  const f = prepared();
  fakeRounds(f, ROUND_TRIP_SCRIPT);
  assert.equal(runLaunch(f, { model: "sonnet" }).status, 0);
  const calls = roundCalls(f);
  assert.deepEqual(calls.map((call) => call.role).sort(), ROUND_TRIP_ROLES);
  for (const call of calls) assert.equal(flagValue(call.args, "--model"), "sonnet", call.role);
});

test("run passes the --effort level to every claude it starts", () => {
  const f = prepared();
  fakeRounds(f, ROUND_TRIP_SCRIPT);
  assert.equal(runLaunch(f, { effort: "high" }).status, 0);
  const calls = roundCalls(f);
  assert.deepEqual(calls.map((call) => call.role).sort(), ROUND_TRIP_ROLES);
  for (const call of calls) assert.equal(flagValue(call.args, "--effort"), "high", call.role);
});

test("run without --effort starts every claude without --effort", () => {
  const f = prepared();
  fakeRounds(f, ROUND_TRIP_SCRIPT);
  assert.equal(runLaunch(f).status, 0);
  const calls = roundCalls(f);
  assert.deepEqual(calls.map((call) => call.role).sort(), ROUND_TRIP_ROLES);
  for (const call of calls) assert.ok(!call.args.includes("--effort"), call.role);
});

test("run with an --effort level outside low, medium, high, xhigh, and max prints the usage, exits 2, and starts no claude", () => {
  const f = prepared();
  fakeRounds(f, ROUND_TRIP_SCRIPT);
  const result = run(f, ["resume", worktreeOf(f), "--effort", "fast"]);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^usage: /);
  assert.deepEqual(roundCalls(f), []);
});

test("run calls implement once and stops with no-progress when the implement child returns an empty session_id and exits 0", () => {
  const f = prepared();
  const empty: Turn = { ...IMPLEMENTED, reply: { session_id: "", result: "finished", total_cost_usd: 0.5, duration_ms: 1200 } };
  fakeRounds(f, { implement: [empty, empty, empty] });
  const result = runLaunch(f);
  const out = assertStopped(result, "no-progress") as unknown as RunOut;
  assert.equal(out.cost_usd, 0.5);
  assert.equal(JSON.parse(result.stderr).total_cost_usd, 0.5);
  assert.deepEqual(out.steps, [{ action: "implement", ok: true, cost_usd: 0.5, duration_ms: 1200 }]);
  assert.match(String(out.detail), /\bimplement\b/);
  assert.deepEqual(roundCalls(f).map((call) => call.role), ["implement"]);
});

test("run on an accepted worktree stops with requirements-changed and no steps when the body changed, and starts no claude", () => {
  const f = implemented();
  fakeReviewer(f, CLEAN);
  assert.equal(review(f).status, 0);
  fakeGh(f, CHANGED_BODY);
  fakeRounds(f, {});
  const out = assertStopped(runLaunch(f), "requirements-changed") as unknown as RunOut;
  assert.equal(out.action, "run");
  assert.deepEqual(out.steps, []);
  assert.equal(out.verdict, "accepted");
  assert.equal(out.rounds, 1);
  assert.deepEqual(roundCalls(f), []);
});

test("run stops at the review after implement with requirements-changed when the body changes while the implement child runs", () => {
  const f = prepared();
  fakeRounds(f, { implement: [{ ...IMPLEMENTED, issue: CHANGED_BODY }], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const out = assertStopped(runLaunch(f), "requirements-changed") as unknown as RunOut;
  assert.deepEqual(actionsOf(out), ["implement", "review"]);
  assert.equal(out.steps[out.steps.length - 1].ok, false);
  assert.equal(out.steps[out.steps.length - 1].reason, "requirements-changed");
  assert.deepEqual(roundCalls(f).map((call) => call.role), ["implement"]);
});

const REREAD_EDITED: Turn = { edit: true, reply: { session_id: "s-1", result: "reread", total_cost_usd: 0.3, duration_ms: 700 } };

const REREAD_UNCHANGED: Turn = { reply: { session_id: "s-1", result: "reread", total_cost_usd: 0.3, duration_ms: 700 } };

const DROP_COMMIT = "git reset -q --hard HEAD^\n";

test("run on a worktree whose reread stopped with not-done starts with reread", () => {
  const f = agreedAfterChange();
  fakeRereader(f, DROP_COMMIT + REREAD_REPLY);
  assertStopped(reread(f), "not-done");
  fakeRounds(f, { reread: [REREAD_EDITED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actionsOf(runOut(result)), ["reread", "review"]);
});

test("run starts with reread when implement wrote no issue_digest, and with review when only the current review lacks it", () => {
  const f = implemented();
  rewriteLaunch(f, (stored) => {
    const { issue_digest: _digest, ...implement } = stored.implement as Record<string, unknown>;
    return { ...stored, implement };
  });
  fakeRounds(f, { reread: [REREAD_UNCHANGED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const fromImplement = runLaunch(f);
  assert.equal(fromImplement.status, 0, fromImplement.stderr);
  assert.equal(runOut(fromImplement).steps[0].action, "reread");

  const g = accepted();
  rewriteLaunch(g, (stored) => {
    const reviews = stored.reviews as Record<string, unknown>[];
    const { issue_digest: _digest, ...last } = reviews[reviews.length - 1];
    return { ...stored, reviews: [...reviews.slice(0, -1), last] };
  });
  fakeRounds(g, { self: [{ reply: shaped("self-2") }], independent: [{ reply: shaped("ind-2") }] });
  const fromReview = runLaunch(g);
  assert.equal(fromReview.status, 0, fromReview.stderr);
  assert.deepEqual(actionsOf(runOut(fromReview)), ["review"]);
});

test("run after agree on an accepted worktree rereads, reviews again, and completes, whether or not the reread edits", () => {
  for (const turn of [REREAD_EDITED, REREAD_UNCHANGED]) {
    const label = turn.edit ? "edited" : "unchanged";
    const f = agreedAfterChange(accepted);
    fakeRounds(f, { reread: [turn], self: [{ reply: shaped("self-2") }], independent: [{ reply: shaped("ind-2") }] });
    const result = runLaunch(f);
    assert.equal(result.status, 0, `${label}: ${result.stderr}`);
    const out = runOut(result);
    assert.equal(out.verdict, "accepted", label);
    assert.equal(out.rounds, 2, label);
    assert.deepEqual(actionsOf(out), ["reread", "review"], label);
    assert.deepEqual(out.steps[0], { action: "reread", ok: true, round: 1, changed: turn.edit === true, cost_usd: 0.3, duration_ms: 700 }, label);
    const first = JSON.parse(result.stderr.split("\n")[0]);
    assert.deepEqual(Object.keys(first).sort(), ["action", "changed", "cost_usd", "duration_ms", "ok", "round", "total_cost_usd"], label);
  }
});

test("run after agree on a rejected worktree rereads first and then reviews the earlier findings with the judging schema", () => {
  const f = agreedAfterChange(rejected);
  fakeRounds(f, {
    reread: [REREAD_EDITED],
    self: [judged("self-2", allStates("fixed"))],
    independent: [judged("ind-2", allStates("fixed"))],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actionsOf(runOut(result)), ["reread", "review"]);
  const self = roundCalls(f).find((call) => call.role === "self");
  assert.ok(self);
  assert.deepEqual(JSON.parse(flagValue(self.args, "--json-schema")), JUDGING_SCHEMA);
});

test("run after agree before implement starts with implement and does not reread", () => {
  const f = agreedAfterChange(prepared);
  fakeRounds(f, { implement: [IMPLEMENTED], reread: [REREAD_UNCHANGED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actionsOf(runOut(result)), ["implement", "review"]);
  assert.ok(!roundCalls(f).some((call) => call.role === "reread"));
});

test("run without agree after the body changed stops with requirements-changed and starts no claude on an accepted or a rejected worktree", () => {
  for (const [label, arrange] of [
    ["accepted", accepted],
    ["rejected", rejected],
  ] as const) {
    const f = arrange();
    fakeGh(f, CHANGED_BODY);
    fakeRounds(f, { reread: [REREAD_UNCHANGED], repair: [REPAIRED] });
    assertStopped(runLaunch(f), "requirements-changed");
    assert.deepEqual(roundCalls(f), [], label);
  }
});

test("run stops with the reason and detail of a reread that fails, and reread is the last step", () => {
  const f = agreedAfterChange();
  fakeRounds(f, { reread: [{ exit: 3 }, { exit: 3 }] });
  const out = assertStopped(runLaunch(f), "child-failed") as unknown as RunOut;
  assert.equal(out.steps[out.steps.length - 1].action, "reread");
  assert.equal(out.detail, outputOf(reread(f)).detail);
});

const CONTINUED: Turn = { change: true, reply: { session_id: "s-1", result: "continued", total_cost_usd: 0.4, duration_ms: 800 } };

const CONTINUED_UNCHECKED: Turn = { reply: { session_id: "s-1", result: "continued", total_cost_usd: 0.4, duration_ms: 800 } };

test("run on a worktree whose implement stopped with not-done continues, reviews, and completes", () => {
  const f = unfinished();
  fakeRounds(f, { continue: [CONTINUED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(actionsOf(out), ["continue", "review"]);
  assert.deepEqual(out.steps[0], { action: "continue", ok: true, round: 1, changed: true, cost_usd: 0.4, duration_ms: 800 });
  const first = JSON.parse(result.stderr.split("\n")[0]);
  assert.deepEqual(Object.keys(first).sort(), ["action", "changed", "cost_usd", "duration_ms", "ok", "round", "total_cost_usd"]);
  assert.equal(first.total_cost_usd, 0.4);
});

test("run on a worktree whose repair stopped with not-done continues and then reviews the earlier findings with the judging schema", () => {
  const f = rejected();
  fakeRepairer(f, DROP_COMMIT + REPAIR_REPLY);
  assertStopped(repair(f), "not-done");
  fakeRounds(f, {
    continue: [CONTINUED],
    self: [judged("self-2", allStates("fixed"))],
    independent: [judged("ind-2", allStates("fixed"))],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actionsOf(runOut(result)), ["continue", "review"]);
  const self = roundCalls(f).find((call) => call.role === "self");
  assert.ok(self);
  assert.deepEqual(JSON.parse(flagValue(self.args, "--json-schema")), JUDGING_SCHEMA);
});

test("run on a worktree whose repair child edited a file and then failed continues and then reviews", () => {
  const f = rejected();
  fakeRepairer(f, `${EDIT_FILE}exit 3\n`);
  assertStopped(repair(f), "child-failed");
  fakeRounds(f, {
    continue: [CONTINUED],
    self: [judged("self-2", allStates("fixed"))],
    independent: [judged("ind-2", allStates("fixed"))],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actionsOf(runOut(result)), ["continue", "review"]);
});

test("run on an accepted worktree edited outside run without a commit starts with continue", () => {
  const f = accepted();
  writeFileSync(join(worktreeOf(f), "README.md"), "edited outside run\n");
  fakeRounds(f, { continue: [CONTINUED], self: [{ reply: shaped("self-2") }], independent: [{ reply: shaped("ind-2") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(runOut(result).steps[0].action, "continue");
});

test("run on a finished worktree with two commits on the base squashes them in continue and goes on to review without starting a continue session", () => {
  const f = implemented();
  const worktree = worktreeOf(f);
  commitFile(worktree, "SECOND.md", "second commit\n");
  assert.equal(git(worktree, "rev-list", "--count", `${baseOf(f)}..HEAD`), "2");
  const tree = git(worktree, "rev-parse", "HEAD^{tree}");
  fakeRounds(f, { continue: [CONTINUED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.equal(out.ok, true);
  assert.deepEqual(actionsOf(out), ["continue", "review"]);
  assert.deepEqual(out.steps[0], { action: "continue", ok: false, reason: "nothing-to-continue" });
  assert.equal(git(worktree, "rev-parse", "HEAD^"), baseOf(f));
  assert.equal(git(worktree, "rev-parse", "HEAD^{tree}"), tree);
  assert.ok(!roundCalls(f).some((call) => call.role === "continue"));
});

test("run after agree on a worktree whose change is not committed starts with reread and does not continue", () => {
  const f = agreedAfterChange(unfinished);
  fakeRounds(f, {
    reread: [REREAD_EDITED],
    continue: [CONTINUED],
    self: [{ reply: shaped("self-1") }],
    independent: [{ reply: shaped("ind-1") }],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actionsOf(runOut(result)), ["reread", "review"]);
  assert.ok(!roundCalls(f).some((call) => call.role === "continue"));
});

test("run stops with not-done after a continue that edits nothing and commits nothing, and a second run stops with not-done and starts no claude", () => {
  const f = unfinished();
  fakeRounds(f, { continue: [CONTINUED_UNCHECKED, CONTINUED_UNCHECKED] });
  const first = assertStopped(runLaunch(f), "not-done", "ask") as unknown as RunOut;
  assert.deepEqual(actionsOf(first), ["continue"]);
  assert.deepEqual(outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) })).recorded_runs, [{ provider: "claude", cost_usd: first.cost_usd }]);
  assert.equal(roundCalls(f).length, 1);
  const before = launchFile(f);
  const second = assertStopped(runLaunch(f), "not-done", "ask") as unknown as RunOut;
  assert.deepEqual(second.steps, []);
  assert.equal(
    second.detail,
    "continue round 1 ended with the change still not committed onto its target commit, and the working tree has not changed since.",
  );
  assert.equal(roundCalls(f).length, 1);
  assert.equal(launchFile(f), before);
});

test("run starts with continue when the last continue ended with done false and the tree was edited outside run since", () => {
  const f = unfinished();
  fakeRounds(f, { continue: [CONTINUED_UNCHECKED, CONTINUED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  assertStopped(runLaunch(f), "not-done");
  writeFileSync(join(worktreeOf(f), "README.md"), "edited outside run\n");
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.deepEqual(actionsOf(out), ["continue", "review"]);
  assert.equal(out.steps[0].round, 2);
});

test("run on an unfinished worktree whose Issue changed and was agreed resumes implement and then rereads", () => {
  const f = interrupted();
  fakeGh(f, CHANGED_BODY);
  assert.equal(agree(f).status, 0);
  fakeRounds(f, { implement: [IMPLEMENTED], reread: [REREAD_UNCHANGED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const out = runOut(runLaunch(f));
  assert.deepEqual(actionsOf(out).slice(0, 2), ["implement", "reread"]);
  assert.ok(roundCalls(f)[0].args.includes("--resume"));
});

test("a new session started for a missing session after an agreed Issue change records the agreed digest, and run then reviews without rereading", () => {
  const f = interrupted();
  fakeGh(f, CHANGED_BODY);
  assert.equal(agree(f).status, 0);
  fakeImplementer(f, [{ exit: 1, stderr: NO_SESSION(interruptedId(f)) }, FINISHED]);
  assert.equal(implementAt(f).status, 0);
  assert.equal(implementRecordOf(f).issue_digest, AGREED_DIGEST);
  fakeRounds(f, { self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(actionsOf(runOut(result)), ["review"]);
});

test("run on an unfinished worktree resumes implement, reviews, and completes, with resumed true in the implement step and its stderr line", () => {
  const f = interrupted();
  const id = interruptedId(f);
  fakeRounds(f, { implement: [IMPLEMENTED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.deepEqual(actionsOf(out), ["implement", "review"]);
  assert.equal(out.steps[0].resumed, true);
  assert.equal(JSON.parse(result.stderr.split("\n")[0]).resumed, true);
  assert.equal(flagValue(roundCalls(f)[0].args, "--resume"), id);
});

test("inspect selects only the interrupted run requested and keeps completed totals separate", () => {
  const f = prepared();
  const root = dirname(launchPathOf(f));
  const inspectRun = (id: string) => outputOf(run(f, { action: "inspect", worktree: worktreeOf(f), runId: id }));
  const interrupted = "run-1700000000000-42-abcdef";
  const later = "run-1700000000001-42-fedcba";
  mkdirSync(join(root, interrupted));
  mkdirSync(join(root, later));
  const progress = join(root, interrupted, "progress.jsonl");
  writeFileSync(progress, '{"total_cost_usd":1}\n{"total_cost_usd":2}\n{"total_cost');
  writeFileSync(join(root, later, "result.json"), JSON.stringify({ action: "run", provider: "claude", steps: [{}], cost_usd: 3 }));
  const summary = inspectRun(interrupted);
  assert.deepEqual(summary.interrupted, { total_cost_usd: 2 });
  assert.deepEqual(summary.recorded_runs, [{ provider: "claude", cost_usd: 3 }]);
  assert.equal(inspectRun(later).interrupted, null);
  assert.equal(inspectRun("run-1700000000000-43-abcdef").interrupted, null);
  const usage = { input_tokens: 6, cached_input_tokens: 1, output_tokens: 4 };
  writeFileSync(progress, JSON.stringify({ total_usage: usage }) + "\n");
  assert.deepEqual(inspectRun(interrupted).interrupted, { total_usage: usage });
  writeFileSync(progress, '{"total_cost_usd":2}\ninvalid\n');
  assert.equal(inspectRun(interrupted).interrupted, null);
});

test("a run reaching its time limit leaves progress but no completed result", () => {
  const f = prepared();
  fakeClaude(f, "sleep 4\n" + SESSION_CHANGE + SESSION_REPLY);
  const result = run(f, { action: "run", worktree: worktreeOf(f) }, { LAUNCH_RUN_TIMEOUT_MS: "1000" });
  assert.equal(result.status, 143);
  assert.equal(result.stdout, "");
  const latest = outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) })).latest_run as string;
  assert.ok(existsSync(join(latest, "progress.jsonl")));
  assert.ok(!existsSync(join(latest, "result.json")));
  const { run_id, next } = JSON.parse(result.stderr.trim());
  assert.deepEqual(next.args, ["resume", worktreeOf(f), "--run-id", run_id]);
  assert.equal(join(dirname(launchPathOf(f)), run_id), latest);
  const snapshot = outputOf(run(f, next.args));
  assert.equal((snapshot.summary as Record<string, unknown>).interrupted, null);
  assert.match(String(snapshot.local_report), /中断分.*未確認/);
});

test("run stopped by SIGTERM while implement waits resumes the same session on the next run", async () => {
  const f = prepared();
  const result = await signalWhileClaudeWaits(f, { action: "run", worktree: worktreeOf(f) }, "SIGTERM", 1);
  assertEndedBySignal(result, 1);
  const first = readFileSync(join(f.logs, "hanging-args"), "utf8").split("\n");
  fakeRounds(f, { implement: [IMPLEMENTED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const again = runLaunch(f);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(runOut(again).steps[0].resumed, true);
  assert.equal(flagValue(roundCalls(f)[0].args, "--resume"), flagValue(first, "--session-id"));
});

test("while run waits for the implement claude, its record has action run and holds that claude's pid, and agree stops with busy naming run", async () => {
  const f = prepared();
  fakeHangingClaude(f);
  const waiting = await startWaiting(f, { action: "run", worktree: worktreeOf(f) });
  try {
    assert.equal((readHolder(f, waiting.pid) as Record<string, unknown>).action, "run");
    assert.deepEqual(readHolder(f, waiting.pid, ".children"), pidsIn(f, "hanging-claude-pids"));
    assert.deepEqual(recordFilesOf(f), [`${waiting.pid}.children.json`, `${waiting.pid}.json`].sort());
    const out = assertStopped(agree(f), "busy");
    assert.equal((out.holder as Record<string, unknown>).action, "run");
  } finally {
    endWaiting(f, waiting);
  }
});

test("while run waits for the two review claudes after implement, its children record holds those two pids and not the implement claude's", async () => {
  const f = prepared();
  writeFileSync(
    join(f.bin, "claude"),
    `#!/bin/sh
prompt=$(cat)
case "$prompt" in
  "Implement GitHub Issue"*)
    echo $$ > "$LOGS/implement-pid"
    git commit -q --allow-empty -m change
    echo '{"type":"result","session_id":"s-1","result":"finished","total_cost_usd":0.5,"duration_ms":1200}'
    exit 0;;
esac
echo $$ >> "$LOGS/hanging-claude-pids"
sleep 60 &
echo $! >> "$LOGS/hanging-sleep-pids"
wait
`,
    { mode: 0o755 },
  );
  const waiting = await startWaiting(f, { action: "run", worktree: worktreeOf(f) }, 2);
  try {
    const children = readHolder(f, waiting.pid, ".children") as number[];
    assert.deepEqual([...children].sort(), [...pidsIn(f, "hanging-claude-pids")].sort());
    assert.equal(children.length, 2);
    assert.ok(!children.includes(pidsIn(f, "implement-pid")[0]));
    waiting.child.kill("SIGTERM");
    assert.equal((await waiting.closed).code, 143);
    const { run_id } = JSON.parse(waiting.output.stderr.trim().split("\n").at(-1)!);
    const summary = outputOf(run(f, { action: "inspect", worktree: worktreeOf(f), runId: run_id }));
    assert.deepEqual(summary.interrupted, { total_cost_usd: 0.5 });
    assert.equal(summary.recorded_runs, null);
  } finally {
    endWaiting(f, waiting);
  }
});

test("no record is left after an action succeeds, an action stops, run completes, or agree ends", () => {
  const succeeded = prepared();
  fakeClaude(succeeded, SESSION_CHANGE + SESSION_REPLY);
  assert.equal(run(succeeded, { action: "implement", worktree: worktreeOf(succeeded) }).status, 0);
  assert.deepEqual(recordFilesOf(succeeded), []);

  const stoppedOne = prepared();
  assertStopped(review(stoppedOne), "not-implemented");
  assert.deepEqual(recordFilesOf(stoppedOne), []);

  const completed = prepared();
  fakeRounds(completed, { implement: [IMPLEMENTED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  assert.equal(runLaunch(completed).status, 0);
  assert.deepEqual(recordFilesOf(completed), []);

  const agreed = prepared();
  assert.equal(agree(agreed).status, 0);
  assert.deepEqual(recordFilesOf(agreed), []);
  assert.ok(existsSync(holdersOf(agreed)));
});

const reportReply = (lead: string, cannotReach: string, betterApproach: string): string =>
  `${lead}\n\n## What the Issue cannot reach\n${cannotReach}\n\n## A better approach\n${betterApproach}`;

const replying = (turn: Turn, result: string): Turn => ({ ...turn, reply: { ...(turn.reply as Record<string, unknown>), result } });

const REPLY_OPENING = "The implementing session replied to the earlier findings";

test("run puts the sections of the implement reply in report, keeps the whole reply in launch.json, and orders report after required", () => {
  const f = prepared();
  const reply = reportReply("finished", "the scope has no bound", "none");
  fakeRounds(f, { implement: [replying(IMPLEMENTED, reply)], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.deepEqual(out.report, { cannot_reach: "the scope has no bound", better_approach: "none" });
  assert.deepEqual(Object.keys(out), ["action", "ok", "verdict", "required", "report", "rounds", "steps", "provider", "cost_usd", "launch_file"]);
  assert.equal(JSON.parse(readFileSync(String(out.launch_file), "utf8")).implement.reply, reply);
});

test("run puts the whole implement reply in report when the reply has no headings", () => {
  const f = prepared();
  fakeRounds(f, { implement: [IMPLEMENTED], self: [{ reply: shaped("self-1") }], independent: [{ reply: shaped("ind-1") }] });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(runOut(result).report, { reply: "finished" });
});

test("run takes report from the repair reply when the implement reply and the repair reply both have sections", () => {
  const f = prepared();
  fakeRounds(f, {
    implement: [replying(IMPLEMENTED, reportReply("finished", "implement limit", "implement idea"))],
    self: [REJECTED.self as Turn, judged("self-2", allStates("fixed"))],
    independent: [REJECTED.independent as Turn, judged("ind-2", allStates("fixed"))],
    repair: [replying(REPAIRED, reportReply("repaired", "repair limit", "repair idea"))],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.equal(out.rounds, 2);
  assert.deepEqual(out.report, { cannot_reach: "repair limit", better_approach: "repair idea" });
});

test("run after agree on an accepted worktree takes report from the reread reply", () => {
  const f = agreedAfterChange(accepted);
  fakeRounds(f, {
    reread: [replying(REREAD_EDITED, reportReply("reread", "reread limit", "reread idea"))],
    self: [{ reply: shaped("self-2") }],
    independent: [{ reply: shaped("ind-2") }],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.deepEqual(actionsOf(out), ["reread", "review"]);
  assert.deepEqual(out.report, { cannot_reach: "reread limit", better_approach: "reread idea" });
});

test("run on a worktree whose repair stopped with not-done takes report from the continue reply", () => {
  const f = rejected();
  fakeRepairer(f, DROP_COMMIT + REPAIR_REPLY);
  assertStopped(repair(f), "not-done");
  fakeRounds(f, {
    continue: [replying(CONTINUED, reportReply("continued", "continue limit", "continue idea"))],
    self: [judged("self-2", allStates("fixed"))],
    independent: [judged("ind-2", allStates("fixed"))],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.deepEqual(actionsOf(out), ["continue", "review"]);
  assert.deepEqual(out.report, { cannot_reach: "continue limit", better_approach: "continue idea" });
});

test("run that continues an unfinished implement and repairs a rejected round takes report from the repair reply", () => {
  const f = unfinished();
  fakeRounds(f, {
    continue: [replying(CONTINUED, reportReply("continued", "continue limit", "continue idea"))],
    self: [REJECTED.self as Turn, judged("self-2", allStates("fixed"))],
    independent: [REJECTED.independent as Turn, judged("ind-2", allStates("fixed"))],
    repair: [replying(REPAIRED, reportReply("repaired", "repair limit", "repair idea"))],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  const out = runOut(result);
  assert.deepEqual(actionsOf(out), ["continue", "review", "repair", "review"]);
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(out.report, { cannot_reach: "repair limit", better_approach: "repair idea" });
});

test("run that stops with disagreement carries the sections of the repair reply in report", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    self: [REJECTED.self as Turn, BOTH_OPEN.self as Turn],
    independent: [REJECTED.independent as Turn, BOTH_OPEN.independent as Turn],
    repair: [replying(UNCHANGED, reportReply("nothing to change", "repair limit", "repair idea"))],
  });
  const out = assertStopped(runLaunch(f), "disagreement") as unknown as RunOut;
  assert.equal(out.ok, false);
  assert.deepEqual(out.report, { cannot_reach: "repair limit", better_approach: "repair idea" });
});

test("run whose implement fails without a reply has a null report", () => {
  const f = prepared();
  fakeRounds(f, { implement: [{ exit: 3 }, { exit: 3 }] });
  const out = assertStopped(runLaunch(f), "child-failed") as unknown as RunOut;
  assert.equal(out.report, null);
});

test("run on a --worktree path that does not exist has a null report", () => {
  const f = fixture();
  const out = assertStopped(run(f, { action: "run", worktree: join(f.root, "missing") }), "not-prepared") as unknown as RunOut;
  assert.equal(out.report, null);
});

const reviewPromptsAfterRepair = (repairReply: string): { independent: string; self: string } => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    self: [REJECTED.self as Turn, judged("self-2", allStates("fixed"))],
    independent: [REJECTED.independent as Turn, judged("ind-2", allStates("fixed"))],
    repair: [replying(REPAIRED, repairReply)],
  });
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  return {
    independent: readFileSync(join(f.logs, "independent-1-stdin"), "utf8"),
    self: readFileSync(join(f.logs, "self-1-stdin"), "utf8"),
  };
};

const REPORT_TEXTS = ["## What the Issue cannot reach", "## A better approach", "the scope has no bound", "use a parser"];

test("the second reviews receive the repair reply without its report sections, and the self-review receives no reply", () => {
  const prompts = reviewPromptsAfterRepair(reportReply("fixed the finding", "the scope has no bound", "use a parser"));
  assert.ok(prompts.independent.includes(REPLY_OPENING), prompts.independent);
  assert.ok(prompts.independent.includes("fixed the finding"), prompts.independent);
  for (const text of REPORT_TEXTS) assert.ok(!prompts.independent.includes(text), text);
  for (const text of [REPLY_OPENING, ...REPORT_TEXTS]) assert.ok(!prompts.self.includes(text), text);
});

test("the second independent review receives a repair reply without headings whole, and no reply paragraph when only the sections were written", () => {
  assert.ok(reviewPromptsAfterRepair("fixed the finding").independent.includes(`${REPLY_OPENING} as follows. Treat the reply as a claim to check, not as a fact.\n\nfixed the finding`));
  const sectionsOnly = reviewPromptsAfterRepair("## What the Issue cannot reach\nthe scope has no bound\n\n## A better approach\nuse a parser");
  assert.ok(!sectionsOnly.independent.includes(REPLY_OPENING), sectionsOnly.independent);
});
