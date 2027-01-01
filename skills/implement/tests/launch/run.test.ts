import { verified } from "../verification/fixtures/replies.ts";
import { freshVerification } from "../verification/fixtures/setup.ts";
import { JUDGING_SCHEMA } from "../review/fixtures/schema.ts";
import { twoCommits, rejectCommit } from "./fixture.ts";
import {
  confirmInterrupted,
  prepareResume,
  CLEAN_RUN,
  NEGATIVE_INPUT,
  testProof,
  digestOf,
  ISSUE_REPLY,
  commitChange,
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
  assertSucceeded,
  worktreeOf,
  launchPathOf,
  launchRecord,
  replaceAfterPreparation,
  shaped,
  CLEAN,
  fakeReviewer,
  implemented,
  flagValue,
  FIRST_REQUIRED,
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
  rewriteLaunch,
  rewriteReview,
  type Turn,
  type Script,
  fakeRounds,
  roundCalls,
  IMPLEMENTED,
  REPAIRED,
  runLaunch,
  prepared,
  CHANGED_BODY,
  launchFile,
  agree,
  reread,
  AGREED_DIGEST,
  REREAD_REPLY,
  fakeRereader,
  accepted,
  unfinished,
  implementRecordOf,
  interrupted,
  interruptedId,
  useLaunchFixture,
  CLEAN_REVIEWS,
  type RunOut,
  ranOk,
  actionsOf,
  runOut,
  FINDING,
  DOC,
  proofImplemented,
  type Stored,
  storedLaunch,
} from "../fixtures/launcher.ts";
import {
  committed,
  writeBody,
  agreedAfterChange,
} from "../fixtures/publish.ts";
import {
  fakeHangingClaude,
  pidsIn,
  signalWhileClaudeWaits,
  assertEndedBySignal,
  recordFilesOf,
  readHolder,
  startWaiting,
} from "../fixtures/process.ts";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";

useLaunchFixture();

const UNCHANGED: Turn = {
  reply: {
    session_id: "s-1",
    result: "nothing to change",
    total_cost_usd: 0.25,
    duration_ms: 900,
  },
};

const judged = (
  session: string,
  states: Record<string, string>,
  findings: Record<string, unknown>[] = [],
): Turn => ({
  reply: judging(session, states, findings),
});

const reportReply = (report: string) =>
  JSON.stringify({ report, capture_required: false });

const replying = (turn: Turn, result: string): Turn => ({
  ...turn,
  reply: { ...(turn.reply as Record<string, unknown>), result },
});

const REPLY_OPENING =
  "The implementing session replied to the earlier findings";

test("run on a prepared worktree implements, reviews, and completes with accepted round 1 when independent review finds nothing", () => {
  const f = prepared();
  const implemented: Turn = {
    ...IMPLEMENTED,
    reply: {
      session_id: "s-1",
      result: "run implement reply",
      total_cost_usd: 0.5,
      duration_ms: 1200,
    },
  };
  fakeRounds(f, { implement: [implemented], ...CLEAN_REVIEWS });
  const out = ranOk(f);
  const stored = storedLaunch(f);
  assert.deepEqual(recordFilesOf(f), []);
  assert.equal(stored.implement.reply, "run implement reply");
  assert.deepEqual(out, {
    action: "run",
    ok: true,
    verdict: "accepted",
    required: [],
    rounds: 1,
    report: "run implement reply",
    provider: "claude",
    launch_file: launchPathOf(f),
    cost_usd: 1.5,
    attempts: stored.attempts,
    steps: [
      { action: "implement", ok: true, cost_usd: 0.5, duration_ms: 1200 },
      {
        action: "review",
        ok: true,
        round: 1,
        verdict: "accepted",
        required_keys: [],
        cost_usd: 1,
      },
    ],
  });
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(summary.recorded_runs, [
    { provider: "claude", cost_usd: 1.5 },
  ]);
  assert.equal(summary.review_output_tokens, null);
  assert.deepEqual(
    (summary.usage_history as Record<string, unknown>[]).map(
      ({
        action,
        round,
        duration_ms,
        cost_usd,
        output_tokens,
      }: Record<string, unknown>) => [
        action,
        round,
        duration_ms,
        cost_usd,
        output_tokens,
      ],
    ),
    [
      ["implement", 1, 1200, 0.5, null],
      ["review", 1, 10, 1, null],
    ],
  );
  assert.equal(Object.hasOwn(storedLaunch(f), "recorded_runs"), false);
  assert.deepEqual(summary.verdicts, ["accepted"]);
  assert.deepEqual(out.report, "run implement reply");
  assert.deepEqual(summary.report, out.report);
  assert.equal(summary.capture_script, undefined);
});

const REJECTED_SCRIPT: Script = {
  implement: [IMPLEMENTED],
  independent: [REJECTED.independent as Turn],
};

const ROUND_TRIP_SCRIPT: Script = {
  ...REJECTED_SCRIPT,
  independent: [
    REJECTED.independent as Turn,
    judged("ind-2", allStates("fixed")),
  ],
  repair: [REPAIRED],
};

const limit = (max: number) => ({
  "value.ts": `export const allowed = (n:number) => n <= ${max};`,
});
const boundary = (n: number, expected: boolean, name = "limit") =>
  `import {test,expect} from "bun:test"; import {allowed} from "./value"; test("${name}",()=>expect(allowed(${n})).toBe(${expected}));`;

function runRepair(
  files: Record<string, string>,
  input = 10,
  locations = ["value.ts:1"],
  extra: Record<string, string> = {},
) {
  return freshVerification(
    {
      independent: [
        { reply: shaped("ind-1", [{ ...FIRST_REQUIRED, locations }]) },
        judged("ind-2", { "1-independent-1": "fixed" }),
      ],
      verify: [
        {
          reply: verified,
          files: { "limit.test.ts": boundary(input, true), ...extra },
        },
      ],
      implement: [{ ...IMPLEMENTED, files: limit(11) }],
      repair: [{ ...REPAIRED, files: { ...limit(10), ...files } }],
    },
    { ...limit(9), "existing.spec.ts": boundary(9, true) },
  );
}

test("required repair can correct only the cited independent test without replacing its case", () => {
  const corrected = boundary(11, false);
  const repairTest = (test: string, location = "limit.test.ts:1") =>
    runRepair({ "limit.test.ts": test }, 11, [location]);
  const unrelated = repairTest(corrected, "value.ts:1");
  assert.match(
    String(assertStopped(unrelated.start(), "verification-failed").detail),
    /limit\.test\.ts/,
  );
  const removed = repairTest(boundary(11, false, "another case"));
  assert.match(
    String(assertStopped(removed.start(), "verification-failed").detail),
    /Missing or duplicate case/,
  );
  writeFileSync(join(removed.worktree, "limit.test.ts"), corrected);
  assert.equal(assertSucceeded(removed.resume()).verdict, "accepted");
  assert.equal(removed.read("limit.test.ts"), corrected);
  assert.equal(removed.roles().filter((role) => role === "repair").length, 1);
});

test("one finding authorizes both cited tests but no third test, including on resume", () => {
  const corrected = boundary(11, false);
  const files = { "limit.test.ts": corrected, "other.test.ts": corrected };
  const targets = [
    "limit.test.ts:1",
    "./other.test.ts:1:2",
    "existing.spec.ts:1",
  ];
  const extra = {
    "other.test.ts": boundary(11, true),
    "third.test.ts": boundary(10, true),
  };
  const attempt = runRepair(
    { ...files, "third.test.ts": boundary(9, true) },
    11,
    targets,
    extra,
  );
  assert.match(
    String(assertStopped(attempt.start(), "verification-failed").detail),
    /third\.test\.ts/,
  );
  const prompt = readFileSync(join(attempt.f.logs, "repair-0-stdin"), "utf8");
  const editable = prompt.split("Editable tests: ")[1].split("\n")[0];
  assert.deepEqual(JSON.parse(editable).sort(), Object.keys(files).sort());
  writeFileSync(
    join(attempt.worktree, "third.test.ts"),
    extra["third.test.ts"],
  );
  assert.equal(assertSucceeded(attempt.resume()).verdict, "accepted");
  assert.equal(attempt.roles().filter((role) => role === "repair").length, 1);
});

test("production repairs must pass new regression tests", () => {
  const add = (expected: boolean) =>
    runRepair({ "extra.test.ts": boundary(11, expected) }).start();
  assertSucceeded(add(false));
  assert.match(
    String(assertStopped(add(true), "verification-failed").detail),
    /Acceptance failed: extra\.test\.ts/,
  );
});

test("production repairs cannot move an existing boundary or delete its file", () => {
  const attempt = runRepair({ "existing.spec.ts": boundary(8, true) }, 10, [
    "existing.spec.ts:1",
  ]);
  const blocked = (result: ReturnType<typeof attempt.start>) =>
    assert.match(
      String(assertStopped(result, "verification-failed").detail),
      /existing\.spec\.ts/,
    );
  blocked(attempt.start());
  unlinkSync(join(attempt.worktree, "existing.spec.ts"));
  blocked(attempt.resume());
  assert.equal(attempt.roles().filter((role) => role === "repair").length, 1);
});

test("run repairs a rejected round and completes when the next review judges every finding fixed, logging each action and the running cost", () => {
  const f = prepared();
  fakeRounds(f, ROUND_TRIP_SCRIPT);
  const result = runLaunch(f);
  const out = assertSucceeded(result) as RunOut;
  assert.equal(out.verdict, "accepted");
  assert.equal(out.rounds, 2);
  assert.deepEqual(out.steps, [
    { action: "implement", ok: true, cost_usd: 0.5, duration_ms: 1200 },
    {
      action: "review",
      ok: true,
      round: 1,
      verdict: "rejected",
      required_keys: EARLIER_KEYS,
      cost_usd: 1,
    },
    {
      action: "repair",
      ok: true,
      round: 1,
      changed: true,
      cost_usd: 0.25,
      duration_ms: 900,
    },
    {
      action: "review",
      ok: true,
      round: 2,
      verdict: "accepted",
      required_keys: [],
      cost_usd: 1,
    },
  ]);
  assert.equal(out.cost_usd, 0.5 + 1 + 0.25 + 1);
  const logs = () =>
    outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) }))
      .latest_run as string;
  const first = logs();
  assert.equal(dirname(first), dirname(launchPathOf(f)));
  assert.match(first, /\/run-\d+-\d+-[a-zA-Z0-9]+$/);
  assert.equal(
    readFileSync(join(first, "progress.jsonl"), "utf8"),
    result.stderr,
  );
  const again = runLaunch(f);
  assert.equal(again.status, 0);
  const second = logs();
  assert.notEqual(second, first);
  assert.equal(readFileSync(join(first, "result.json"), "utf8"), result.stdout);
  assert.equal(readFileSync(join(second, "result.json"), "utf8"), again.stdout);
  assert.equal(readFileSync(join(second, "progress.jsonl"), "utf8"), "");
  const lines = result.stderr
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  let total = 0;
  assert.deepEqual(
    lines,
    out.steps.map((step) => {
      total += step.cost_usd as number;
      return { ...step, total_cost_usd: total };
    }),
  );
  assert.equal(lines.length, 4);
  assert.equal(lines.at(-1)!.total_cost_usd, out.cost_usd);
});

test("run stops with disagreement after one repair when the repair changes nothing and the next review keeps the finding open", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    independent: [REJECTED.independent as Turn, BOTH_OPEN.independent as Turn],
    repair: [replying(UNCHANGED, reportReply("nothing to change")), UNCHANGED],
  });
  const out = assertStopped(runLaunch(f), "disagreement") as RunOut;
  assert.equal(out.action, "run");
  assert.equal(out.ok, false);
  assert.equal(out.report, "nothing to change");
  assert.deepEqual(
    out.required.map((entry) => entry.key),
    EARLIER_KEYS,
  );
  assert.equal(out.verdict, "rejected");
  assert.equal(out.rounds, 2);
  assert.deepEqual(actionsOf(out), ["implement", "review", "repair", "review"]);
  assert.equal(
    roundCalls(f).filter((call) => call.role === "repair").length,
    1,
  );
});

test("run completes when the repair changes nothing and the next review withdraws every finding", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    independent: [
      REJECTED.independent as Turn,
      judged("ind-2", allStates("withdrawn")),
    ],
    repair: [UNCHANGED],
  });
  const out = ranOk(f);
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(actionsOf(out), ["implement", "review", "repair", "review"]);
  assert.equal(out.steps[2].changed, false);
});

test("run repairs again without stopping when the repair changes nothing and the next review withdraws the finding but reports a new one", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    independent: [
      REJECTED.independent as Turn,
      judged("ind-2", allStates("withdrawn"), [FIRST_REQUIRED]),
      judged("ind-3", { "2-independent-1": "fixed" }),
    ],
    repair: [UNCHANGED, REPAIRED],
  });
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), [
    "implement",
    "review",
    "repair",
    "review",
    "repair",
    "review",
  ]);
  assert.deepEqual(out.steps[3].required_keys, ["2-independent-1"]);
  assert.equal(out.rounds, 3);
});

test("run stops with not-converging after round 3 when the same finding stays open after two repairs that changed the tree", () => {
  const f = prepared();
  fakeRounds(f, {
    ...REJECTED_SCRIPT,
    independent: [
      REJECTED.independent as Turn,
      BOTH_OPEN.independent as Turn,
      judged("ind-3", allStates("open")),
    ],
    repair: [REPAIRED, REPAIRED, REPAIRED],
  });
  const out = assertStopped(runLaunch(f), "not-converging") as RunOut;
  assert.deepEqual(actionsOf(out), [
    "implement",
    "review",
    "repair",
    "review",
    "repair",
    "review",
  ]);
  assert.equal(out.rounds, 3);
  assert.deepEqual(
    out.required.map((entry) => entry.key),
    EARLIER_KEYS,
  );
});

for (const acceptedAt of [4, 11]) {
  test(`run with a new key each round accepts at round ${acceptedAt}`, () => {
    const f = prepared();
    const rounds = Array.from({ length: acceptedAt }, (_, i) => i + 1);
    const evaluations = (n: number) =>
      n === 1 ? {} : { [`${n - 1}-independent-1`]: "fixed" };
    fakeRounds(f, {
      implement: [IMPLEMENTED],
      independent: rounds.map((n) =>
        judged(
          `reviewer-${n}`,
          evaluations(n),
          n === acceptedAt ? [] : [{ ...FIRST_REQUIRED, condition: `c${n}` }],
        ),
      ),
      repair: rounds.slice(1).map(() => REPAIRED),
    });
    let result = runLaunch(f);
    const keys = rounds.map((n) =>
      n === acceptedAt ? [] : [`${n}-independent-1`],
    );
    if (acceptedAt === 11) {
      const paused = assertStopped(result, "step-limit", "ask") as RunOut;
      assert.equal(paused.steps.length, 20);
      assert.equal(paused.rounds, 10);
      assert.deepEqual(reviewKeysOf(paused), keys.splice(0, 10));
      assert.equal((launchRecord(worktreeOf(f)) as Stored).repairs.length, 9);
      assert.deepEqual((paused.next as { args: string[] }).args, [
        "resume",
        worktreeOf(f),
      ]);
      result = runLaunch(f);
      assert.deepEqual(actionsOf(runOut(result)), ["repair", "review"]);
    }
    const out = assertSucceeded(result) as RunOut;
    assert.equal(out.verdict, "accepted");
    assert.equal(out.rounds, acceptedAt);
    assert.deepEqual(reviewKeysOf(out), keys);
  });
}

const readmeProof = (text: string): Record<string, unknown> => ({
  kind: "test",
  path: `readme-${text.replace(/\W+/g, "-")}.test.ts`,
  content: `import { expect, test } from "bun:test";\nimport { readFileSync } from "node:fs";\ntest("README mentions ${text}", () => expect(readFileSync(new URL("./README.md", import.meta.url), "utf8")).toContain("${text}"));\n`,
  rule: "",
});

const quotedCounterexample = (
  text: string,
  condition: string,
): Record<string, unknown> => ({
  ...FINDING,
  quote_id: 1,
  proof: readmeProof(text),
  evidence: DOC,
  condition,
});

test("three distinct failures citing one requirement can all be repaired", () => {
  const f = proofImplemented();
  fakeRounds(f, {
    independent: [
      {
        reply: shaped("reviewer-1", [quotedCounterexample("repair 0", "c1")]),
      },
      {
        reply: shaped("reviewer-2", [quotedCounterexample("repair 1", "c2")]),
      },
      {
        reply: shaped("reviewer-3", [quotedCounterexample("repair 2", "c3")]),
      },
      { reply: shaped("reviewer-4") },
    ],
    repair: [REPAIRED, REPAIRED, REPAIRED],
  });
  const out = assertSucceeded(runLaunch(f)) as RunOut;
  assert.deepEqual(reviewKeysOf(out), [
    ["1-independent-1"],
    ["2-independent-1"],
    ["3-independent-1"],
    [],
  ]);
  assert.equal(out.verdict, "accepted");
});

const reviewKeysOf = (out: RunOut): unknown[] =>
  out.steps
    .filter((step) => step.action === "review")
    .map((step) => step.required_keys);

test("run stops with the reason and detail of an implement that fails, and implement is the last step", () => {
  const f = prepared();
  fakeRounds(f, { implement: [{ exit: 3 }] });
  const out = assertStopped(runLaunch(f), "child-failed") as RunOut;
  assert.deepEqual(out.steps, [
    { action: "implement", ok: false, reason: "child-failed" },
  ]);
  assert.equal(out.verdict, null);
  assert.equal(out.report, null);
  assert.deepEqual(out.required, []);
  assert.equal(out.rounds, 0);
  assert.equal(out.cost_usd, 0);
  assert.equal(out.launch_file, launchPathOf(f));
  assert.equal(String(out.detail).trim(), "claude -p exited 3.");
});

test("run stops with the reason and detail of a review that fails, and review is the last step", () => {
  const f = prepared();
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    independent: [{ reply: "not json" }],
  });
  const out = assertStopped(runLaunch(f), "review-failed") as RunOut;
  assert.deepEqual(out.steps.at(-1), {
    action: "review",
    ok: false,
    cost_usd: 0,
    reason: "review-failed",
  });
  assert.equal(out.rounds, 0);
  assert.equal(
    String(out.detail).trim(),
    "The independent review gave no readable result: claude -p printed no JSON object.",
  );
});

test("run stops with the reason and detail of a repair whose change launch.ts cannot commit, after acceptance", () => {
  const f = prepared();
  rejectCommit(
    f,
    "if grep -q '^repair' README.md; then echo repair rejected >&2; exit 1; fi",
  );
  fakeRounds(f, ROUND_TRIP_SCRIPT);
  const out = assertStopped(runLaunch(f), "commit-failed") as RunOut;
  assert.equal(out.steps.at(-1)?.action, "review");
  assert.match(String(out.detail), /repair rejected/);
  assert.equal(out.verdict, "accepted");
  assert.equal(git(worktreeOf(f), "rev-parse", "HEAD"), baseOf(f));
});

test("run on a worktree whose round 1 was rejected starts with repair", () => {
  const f = rejected();
  fakeRounds(f, {
    independent: [judged("ind-2", allStates("fixed"))],
    repair: [REPAIRED],
  });
  assert.deepEqual(actionsOf(ranOk(f)), ["repair", "review"]);
});

test("run makes its first decision from the provider record and refreshes after a step", () => {
  const f = accepted();
  const replacement = { ...launchRecord(worktreeOf(f)), reviews: [] };
  const first = replaceAfterPreparation(f, "run", replacement);
  const out = assertSucceeded(first) as RunOut;
  assert.deepEqual(out.steps, []);
  assert.equal(out.provider, "claude");
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(launchRecord(worktreeOf(f)), replacement);

  fakeReviewer(f, CLEAN);
  const second = ranOk(f);
  assert.deepEqual(actionsOf(second), ["review"]);
  assert.equal(second.verdict, "accepted");
  assert.equal(
    (launchRecord(worktreeOf(f)) as Stored).reviews[0].verdict,
    "accepted",
  );
});

test("run on an accepted worktree completes with no steps and zero cost, and starts no claude", () => {
  const f = accepted();
  fakeRounds(f, {});
  const result = runLaunch(f);
  const out = assertSucceeded(result) as RunOut;
  assert.equal(out.verdict, "accepted");
  assert.equal(out.rounds, 1);
  assert.deepEqual(out.steps, []);
  assert.equal(out.cost_usd, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(roundCalls(f), []);
});

test("run starts with review when the tree changed and was committed after the last review", () => {
  const f = accepted();
  writeFileSync(join(worktreeOf(f), "README.md"), "edited outside run\n");
  commitChange(f);
  fakeRounds(f, {
    independent: [{ reply: shaped("ind-2") }],
  });
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), ["review"]);
  assert.equal(out.rounds, 2);
});

test("resume rejects unprepared, missing and non-Git worktrees before starting a worker", () => {
  const f = fixture();
  fakeRounds(f, { implement: [IMPLEMENTED] });
  for (const path of [f.repo, join(f.root, "missing"), f.logs])
    assertStopped(run(f, ["resume", path]), "confirmation-mismatch");
  assert.ok(
    !existsSync(
      git(
        f.repo,
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "agent-gate",
      ),
    ),
  );
  assert.deepEqual(roundCalls(f), []);
});

const ROUND_TRIP_ROLES = ["implement", "independent", "independent", "repair"];

const earlierReport = "previous implementation limits";
const EMPTY_SUMMARY = reportReply("");
for (const [option, value, reply, lead] of [
  ["model", "sonnet", reportReply("fixed the finding"), "fixed the finding"],
  ["effort", "high", "fixed the finding", "fixed the finding"],
  ["effort", undefined, EMPTY_SUMMARY, ""],
] as const) {
  test(`run forwards --${option} (${value ?? "omitted"}) and only the latest repair reply to independent review`, () => {
    const f = prepared();
    fakeRounds(f, {
      ...ROUND_TRIP_SCRIPT,
      implement: [replying(IMPLEMENTED, reportReply(earlierReport))],
      repair: [replying(REPAIRED, reply)],
    });
    const result = runLaunch(f, { [option]: value });
    const out = assertSucceeded(result) as RunOut;
    assert.equal(out.rounds, 2);
    assert.equal(out.report, lead || earlierReport);
    const calls = roundCalls(f);
    assert.deepEqual(calls.map((call) => call.role).sort(), ROUND_TRIP_ROLES);
    for (const { args, role } of calls) {
      const flag = `--${option}`;
      assert.equal(
        args.includes(flag) ? flagValue(args, flag) : undefined,
        value,
        role,
      );
    }
    const independent = readFileSync(
      join(f.logs, "independent-1-stdin"),
      "utf8",
    );
    if (lead)
      assert.ok(
        independent.includes(
          `${REPLY_OPENING} as follows. Treat the reply as a claim to check, not as a fact.\n\n${lead}`,
        ),
      );
    else assert.ok(!independent.includes(REPLY_OPENING));
    assert.ok(!independent.includes(earlierReport));
  });
}

test("a missing option value cannot consume a restriction or start work", () => {
  const f = prepared();
  fakeRounds(f, ROUND_TRIP_SCRIPT);
  for (const flag of ["--no-publish", "--require-check"]) {
    const result = run(f, ["resume", worktreeOf(f), "--model", flag]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^usage: /);
  }
  assert.deepEqual(roundCalls(f), []);
});

test("resume forwards provider-specific effort to the implementer and reviewers", () => {
  const f = prepareResume();
  fakeRounds(f, CLEAN_RUN);
  assertSucceeded(run(f, ["resume", worktreeOf(f), "--effort", "fast"]));
  assert.deepEqual(
    roundCalls(f).map(({ args }) => flagValue(args, "--effort")),
    ["fast", "fast", "fast"],
  );
});

test("run calls implement once and stops with child-failed when the implement child returns an empty session_id and exits 0", () => {
  const f = prepared();
  const empty: Turn = {
    ...IMPLEMENTED,
    reply: {
      session_id: "",
      result: "finished",
      total_cost_usd: 0.5,
      duration_ms: 1200,
    },
  };
  fakeRounds(f, { implement: [empty, empty, empty] });
  const result = runLaunch(f);
  const out = assertStopped(result, "child-failed") as RunOut;
  assert.match(String(out.detail), /no session_id string/);
  assert.equal(out.cost_usd, 0.5);
  assert.equal(JSON.parse(result.stderr).total_cost_usd, 0.5);
  assert.deepEqual(actionsOf(out), ["implement"]);
  assert.equal(out.steps[0].ok, false);
  assert.deepEqual(
    roundCalls(f).map((call) => call.role),
    ["implement"],
  );
});

test("run stops at the review after implement with requirements-changed when the body changes while the implement child runs", () => {
  const f = prepared();
  fakeRounds(f, {
    implement: [{ ...IMPLEMENTED, issue: CHANGED_BODY }],
    ...CLEAN_REVIEWS,
  });
  const out = assertStopped(runLaunch(f), "requirements-changed") as RunOut;
  assert.deepEqual(actionsOf(out), ["implement", "review"]);
  assert.equal(out.steps.at(-1)!.ok, false);
  assert.equal(out.steps.at(-1)!.reason, "requirements-changed");
  assert.deepEqual(
    roundCalls(f).map((call) => call.role),
    ["implement"],
  );
});

const REREAD_EDITED: Turn = {
  edit: true,
  reply: {
    session_id: "s-1",
    result: "reread",
    total_cost_usd: 0.3,
    duration_ms: 700,
  },
};

const REREAD_UNCHANGED: Turn = {
  reply: {
    session_id: "s-1",
    result: "reread",
    total_cost_usd: 0.3,
    duration_ms: 700,
  },
};

const DROP_COMMIT = "rm -f CHANGE.md\n";

test("run retains the pending reread without resending after not-done", () => {
  const f = agreedAfterChange();
  fakeRereader(f, DROP_COMMIT + REREAD_REPLY);
  assertStopped(reread(f), "not-done");
  fakeRounds(f, { reread: [REREAD_EDITED], ...CLEAN_REVIEWS });
  assertStopped(runLaunch(f), "not-done");
  assert.deepEqual(roundCalls(f), []);
});

test("run starts with reread when implement wrote no issue_digest, and rejects a damaged review", () => {
  const f = implemented();
  rewriteLaunch(f, (stored) => {
    const { issue_digest: _digest, ...implement } = stored.implement as Record<
      string,
      unknown
    >;
    return { ...stored, implement };
  });
  fakeRounds(f, { reread: [REREAD_UNCHANGED], ...CLEAN_REVIEWS });
  const fromImplement = runLaunch(f);
  assert.equal(fromImplement.status, 0, fromImplement.stderr);
  assert.equal(runOut(fromImplement).steps[0].action, "reread");

  const g = accepted();
  rewriteReview(
    g,
    -1,
    ({ issue_digest: _digest, empty_seal: _seal, ...last }) => last,
  );
  fakeRounds(g, {
    independent: [{ reply: shaped("ind-2") }],
  });
  assertStopped(runLaunch(g), "review-inconsistent");
});

test("run after agree on an accepted worktree rereads, reviews again, and completes, whether or not the reread edits", () => {
  for (const turn of [
    replying(REREAD_EDITED, reportReply("reread")),
    REREAD_UNCHANGED,
  ]) {
    const label = turn.edit ? "edited" : "unchanged";
    const f = agreedAfterChange(accepted);
    fakeRounds(f, {
      reread: [turn],
      independent: [{ reply: shaped("ind-2") }],
    });
    const result = runLaunch(f);
    assert.equal(result.status, 0, `${label}: ${result.stderr}`);
    const out = runOut(result);
    assert.equal(out.verdict, "accepted", label);
    assert.equal(out.rounds, 2, label);
    if (turn.edit) assert.equal(out.report, "reread");
    assert.deepEqual(actionsOf(out), ["reread", "review"], label);
    assert.deepEqual(
      out.steps[0],
      {
        action: "reread",
        ok: true,
        round: 1,
        changed: turn.edit === true,
        cost_usd: 0.3,
        duration_ms: 700,
      },
      label,
    );
    const first = JSON.parse(result.stderr.split("\n", 1)[0]);
    assert.deepEqual(
      Object.keys(first).sort(),
      [
        "action",
        "changed",
        "cost_usd",
        "duration_ms",
        "ok",
        "round",
        "total_cost_usd",
      ],
      label,
    );
  }
});

test("run after agree on a rejected worktree rereads first and then reviews the earlier findings with the judging schema", () => {
  const f = agreedAfterChange(rejected);
  fakeRounds(f, {
    reread: [REREAD_EDITED],
    independent: [judged("ind-2", allStates("fixed"))],
  });
  assert.deepEqual(actionsOf(ranOk(f)), ["reread", "review"]);
  const reviewer = roundCalls(f).find((call) => call.role === "independent");
  assert.ok(reviewer);
  assert.deepEqual(
    JSON.parse(flagValue(reviewer.args, "--json-schema")),
    JUDGING_SCHEMA,
  );
});

test("run after agree before implement starts with implement and does not reread", () => {
  const f = agreedAfterChange(prepared);
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    reread: [REREAD_UNCHANGED],
    ...CLEAN_REVIEWS,
  });
  assert.deepEqual(actionsOf(ranOk(f)), ["implement", "review"]);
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
    const out = assertStopped(runLaunch(f), "requirements-changed") as RunOut;
    assert.equal(out.action, "run");
    if (label === "accepted") assert.deepEqual(out.steps, []);
    assert.equal(out.verdict, label);
    assert.equal(out.rounds, 1);
    assert.deepEqual(roundCalls(f), [], label);
  }
});

test("run stops with the reason and detail of a reread that fails, and reread is the last step", () => {
  const f = agreedAfterChange();
  fakeRounds(f, { reread: [{ exit: 3 }] });
  const out = assertStopped(runLaunch(f), "child-failed") as RunOut;
  assert.equal(out.steps.at(-1)!.action, "reread");
  assert.equal(String(out.detail).trim(), "claude -p exited 3.");
});

const CONTINUED: Turn = {
  change: true,
  reply: {
    session_id: "s-1",
    result: "continued",
    total_cost_usd: 0.4,
    duration_ms: 800,
  },
};

const CONTINUED_UNCHECKED: Turn = {
  reply: {
    session_id: "s-1",
    result: "continued",
    total_cost_usd: 0.4,
    duration_ms: 800,
  },
};

test("run on a worktree whose implement stopped with not-done continues, reviews, and completes", () => {
  const f = unfinished();
  fakeRounds(f, { continue: [CONTINUED], ...CLEAN_REVIEWS });
  const result = runLaunch(f);
  const out = assertSucceeded(result) as RunOut;
  assert.equal(out.verdict, "accepted");
  assert.deepEqual(actionsOf(out), ["continue", "review"]);
  assert.deepEqual(out.steps[0], {
    action: "continue",
    ok: true,
    round: 1,
    changed: true,
    cost_usd: 0.4,
    duration_ms: 800,
  });
  const first = JSON.parse(result.stderr.split("\n", 1)[0]);
  assert.deepEqual(Object.keys(first).sort(), [
    "action",
    "changed",
    "cost_usd",
    "duration_ms",
    "ok",
    "round",
    "total_cost_usd",
  ]);
  assert.equal(first.total_cost_usd, 0.4);
});

for (const [reason, script] of [
  ["not-done", DROP_COMMIT + REPAIR_REPLY],
  ["child-failed", EDIT_FILE + "exit 3\n"],
]) {
  test(`run continues after repair stops with ${reason}, then reviews earlier findings with the judging schema`, () => {
    const f = rejected();
    fakeRepairer(f, script);
    assertStopped(repair(f), reason);
    fakeRounds(f, {
      continue: [replying(CONTINUED, reportReply("continued"))],
      independent: [judged("ind-2", allStates("fixed"))],
    });
    const out = ranOk(f);
    assert.deepEqual(actionsOf(out), ["continue", "review"]);
    assert.equal(out.report, "continued");
    const reviewer = roundCalls(f).find((call) => call.role === "independent");
    assert.ok(reviewer);
    assert.deepEqual(
      JSON.parse(flagValue(reviewer.args, "--json-schema")),
      JUDGING_SCHEMA,
    );
  });
}

test("run on an accepted worktree edited outside run without a commit starts with continue", () => {
  const f = accepted();
  writeFileSync(join(worktreeOf(f), "README.md"), "edited outside run\n");
  fakeRounds(f, {
    continue: [CONTINUED],
    independent: [{ reply: shaped("ind-2") }],
  });
  assert.equal(ranOk(f).steps[0].action, "continue");
});

test("run on a finished worktree with two commits on the base reviews them before squashing without starting a continue session", () => {
  const { f, worktree, tree } = twoCommits();
  fakeRounds(f, { continue: [CONTINUED], ...CLEAN_REVIEWS });
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), ["review"]);
  assert.equal(git(worktree, "rev-parse", "HEAD^"), baseOf(f));
  assert.equal(git(worktree, "rev-parse", "HEAD^{tree}"), tree);
  assert.ok(!roundCalls(f).some((call) => call.role === "continue"));
});

test("run after agree on a worktree whose change is not committed starts with reread and does not continue", () => {
  const f = agreedAfterChange(unfinished);
  fakeRounds(f, {
    reread: [REREAD_EDITED],
    continue: [CONTINUED],
    independent: [{ reply: shaped("ind-1") }],
  });
  assert.deepEqual(actionsOf(ranOk(f)), ["reread", "review"]);
  assert.ok(!roundCalls(f).some((call) => call.role === "continue"));
});

test("run stops with not-done after a continue that edits nothing and commits nothing, and a second run stops with not-done and starts no claude", () => {
  const f = unfinished();
  fakeRounds(f, { continue: [CONTINUED_UNCHECKED, CONTINUED_UNCHECKED] });
  const first = assertStopped(runLaunch(f), "not-done", "ask") as RunOut;
  assert.deepEqual(actionsOf(first), ["continue"]);
  assert.deepEqual(
    outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) }))
      .recorded_runs,
    [{ provider: "claude", cost_usd: first.cost_usd }],
  );
  assert.equal(roundCalls(f).length, 1);
  const before = launchFile(f);
  const second = assertStopped(runLaunch(f), "not-done", "ask") as RunOut;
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
  fakeRounds(f, {
    continue: [CONTINUED_UNCHECKED, CONTINUED],
    ...CLEAN_REVIEWS,
  });
  assertStopped(runLaunch(f), "not-done");
  writeFileSync(join(worktreeOf(f), "README.md"), "edited outside run\n");
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), ["continue", "review"]);
  assert.equal(out.steps[0].round, 2);
});

test("a changed agreement archives the interrupted session and starts a fresh implementation", () => {
  const f = interrupted();
  const previous = interruptedId(f);
  fakeGh(f, CHANGED_BODY);
  assertSucceeded(agree(f));
  const stored = launchRecord(worktreeOf(f));
  assert.equal(stored.implement, undefined);
  assert.partialDeepStrictEqual(stored.invalidated_work, [
    { implement: { session_id: previous } },
  ]);
  fakeRounds(f, CLEAN_RUN);
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), ["implement", "review"]);
  assert.equal(implementRecordOf(f).issue_digest, AGREED_DIGEST);
  assert.ok(!roundCalls(f)[0].args.includes("--resume"));
});

test("run on an unfinished worktree resumes implement, reviews, and completes, with resumed true in the implement step and its stderr line", () => {
  const f = interrupted();
  const id = interruptedId(f);
  fakeRounds(f, CLEAN_RUN);
  const result = runLaunch(f);
  const out = assertSucceeded(result) as RunOut;
  assert.deepEqual(actionsOf(out), ["implement", "review"]);
  assert.equal(out.steps[0].resumed, true);
  assert.equal(JSON.parse(result.stderr.split("\n", 1)[0]).resumed, true);
  assert.equal(flagValue(roundCalls(f)[0].args, "--resume"), id);
});

test("inspect selects only the interrupted run requested and keeps completed totals separate", () => {
  const f = prepared();
  const root = dirname(launchPathOf(f));
  const inspectRun = (id: string) =>
    outputOf(run(f, { action: "inspect", worktree: worktreeOf(f), runId: id }));
  const interrupted = "run-1700000000000-42-abcdef";
  const later = "run-1700000000001-42-fedcba";
  mkdirSync(join(root, interrupted));
  mkdirSync(join(root, later));
  const progress = join(root, interrupted, "progress.jsonl");
  writeFileSync(
    progress,
    '{"total_cost_usd":1}\n{"total_cost_usd":2}\n{"total_cost',
  );
  writeFileSync(
    join(root, later, "result.json"),
    JSON.stringify({
      action: "run",
      provider: "claude",
      steps: [{}],
      cost_usd: 3,
    }),
  );
  const summary = inspectRun(interrupted);
  assert.deepEqual(summary.interrupted, { total_cost_usd: 2 });
  assert.deepEqual(summary.recorded_runs, [
    { provider: "claude", cost_usd: 3 },
  ]);
  assert.equal(inspectRun(later).interrupted, null);
  assert.equal(inspectRun("run-1700000000000-43-abcdef").interrupted, null);
  const usage = { input_tokens: 6, cached_input_tokens: 1, output_tokens: 4 };
  writeFileSync(progress, JSON.stringify({ total_usage: usage }) + "\n");
  assert.deepEqual(inspectRun(interrupted).interrupted, { total_usage: usage });
  writeFileSync(progress, '{"total_cost_usd":2}\ninvalid\n');
  assert.equal(inspectRun(interrupted).interrupted, null);
  const large = JSON.stringify({ note: "あ".repeat(4000), total_cost_usd: 7 });
  for (const tail of ["", "x".repeat(4095), "x".repeat(9000)]) {
    writeFileSync(progress, '{"total_cost_usd":1}\n' + large + "\n" + tail);
    assert.deepEqual(inspectRun(interrupted).interrupted, {
      total_cost_usd: 7,
    });
  }
  for (const text of ["", large, large + "\n\n"]) {
    writeFileSync(progress, text);
    assert.equal(inspectRun(interrupted).interrupted, null);
  }
});

test("a run reaching its time limit leaves progress but no completed result", () => {
  const f = prepared();
  fakeClaude(f, "sleep 4\n" + SESSION_CHANGE + SESSION_REPLY);
  const result = run(
    f,
    { action: "run", worktree: worktreeOf(f) },
    { LAUNCH_RUN_TIMEOUT_MS: "1000" },
  );
  assert.equal(result.status, 143);
  assert.equal(result.stdout, "");
  const latest = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  ).latest_run as string;
  assert.ok(existsSync(join(latest, "progress.jsonl")));
  assert.ok(!existsSync(join(latest, "result.json")));
  const { run_id, next } = JSON.parse(result.stderr.trim());
  assert.deepEqual(next.args, ["resume", worktreeOf(f), "--run-id", run_id]);
  assert.equal(join(dirname(launchPathOf(f)), run_id), latest);
  const snapshot = outputOf(run(f, next.args));
  assert.equal((snapshot.summary as Record<string, unknown>).interrupted, null);
});

test("run stopped by SIGTERM while implement waits resumes the same session on the next run", async () => {
  const f = prepared();
  const result = await signalWhileClaudeWaits(
    f,
    { action: "run", worktree: worktreeOf(f) },
    "SIGTERM",
    1,
  );
  assertEndedBySignal(result, 1);
  const first = readFileSync(join(f.logs, "hanging-args"), "utf8").split("\n");
  fakeRounds(f, CLEAN_RUN);
  assert.equal(assertSucceeded(confirmInterrupted(f)).resumed, true);
  assert.deepEqual(actionsOf(ranOk(f)), ["review"]);
  assert.equal(
    flagValue(roundCalls(f)[0].args, "--resume"),
    flagValue(first, "--session-id"),
  );
});

test("while run waits for the implement claude, its record has action run and holds that claude's pid, and agree stops with busy naming run", async () => {
  const f = prepared();
  fakeHangingClaude(f);
  await using waiting = await startWaiting(f, {
    action: "run",
    worktree: worktreeOf(f),
  });
  assert.equal(
    (readHolder(f, waiting.pid) as Record<string, unknown>).action,
    "run",
  );
  assert.deepEqual(
    readHolder(f, waiting.pid, ".children"),
    pidsIn(f, "hanging-claude-pids"),
  );
  assert.deepEqual(
    recordFilesOf(f),
    [`${waiting.pid}.children.json`, `${waiting.pid}.json`].sort(),
  );
  const worktree = worktreeOf(f);
  const live = assertSucceeded(
    run(f, ["resume", worktree, "--inspect", "local"]),
  );
  const latest = (live.summary as { latest_run: string }).latest_run;
  const snapshot = assertSucceeded(
    run(f, ["resume", worktree, "--run-id", basename(latest)]),
  );
  assert.equal(
    (snapshot.summary as Record<string, unknown>).latest_run,
    latest,
  );
  const out = assertStopped(agree(f), "busy");
  assert.equal((out.holder as Record<string, unknown>).action, "run");
});

test("while run waits for independent review after implement, its children record holds the reviewer pid and not the implement claude's", async () => {
  const f = prepared();
  writeFileSync(
    join(f.bin, "claude"),
    `#!/bin/sh
prompt=$(cat)
case "$prompt" in
  "Implement GitHub Issue"*)
    echo $$ > "$LOGS/implement-pid"
    echo change > CHANGE.md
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
  await using waiting = await startWaiting(
    f,
    { action: "run", worktree: worktreeOf(f) },
    1,
  );
  const children = readHolder(f, waiting.pid, ".children") as number[];
  assert.deepEqual(
    children.toSorted((a, b) => a - b),
    pidsIn(f, "hanging-claude-pids").sort((a, b) => a - b),
  );
  assert.equal(children.length, 1);
  assert.ok(!children.includes(pidsIn(f, "implement-pid")[0]));
  assert.equal((await waiting.stop("SIGTERM")).code, 143);
  const { run_id } = JSON.parse(
    waiting.output.stderr.trim().split("\n").at(-1)!,
  );
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f), runId: run_id }),
  );
  assert.deepEqual(summary.interrupted, { total_cost_usd: 0.5 });
  assert.equal(summary.recorded_runs, null);
});

for (const structured of [true, false]) {
  test(`${structured ? "structured" : "plain"} reports preserve Markdown in the run, saved reply and inspection`, () => {
    const f = prepared();
    const report =
      "完了\n## What the Issue cannot reach\nCheck deployment.\n## A better approach\nAsk the owner.";
    const reply = structured
      ? { structured_output: { report, capture_required: false } }
      : { result: report };
    fakeRounds(f, {
      implement: [{ ...IMPLEMENTED, reply: { session_id: "s-1", ...reply } }],
      ...CLEAN_REVIEWS,
    });
    const out = ranOk(f);
    assert.equal(out.report, report);
    assert.equal(
      JSON.parse(readFileSync(String(out.launch_file), "utf8")).implement.reply,
      report,
    );
    assert.equal(
      assertSucceeded(run(f, { action: "inspect", worktree: worktreeOf(f) }))
        .report,
      report,
    );
  });
}

test("run that continues an unfinished implement and repairs a rejected round takes report from the repair reply", () => {
  const f = unfinished();
  fakeRounds(f, {
    continue: [replying(CONTINUED, reportReply("continued"))],
    independent: [
      REJECTED.independent as Turn,
      judged("ind-2", allStates("fixed")),
    ],
    repair: [replying(REPAIRED, reportReply("repaired"))],
  });
  const out = ranOk(f);
  assert.deepEqual(actionsOf(out), ["continue", "review", "repair", "review"]);
  assert.equal(out.verdict, "accepted");
  assert.equal(out.report, "repaired");
});

test("unavailable usage history warns without blocking review", () => {
  const f = prepared();
  mkdirSync(join(dirname(launchPathOf(f)), "usage.jsonl"));
  fakeRounds(f, CLEAN_RUN);
  const result = runLaunch(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(runOut(result).verdict, "accepted");
  assert.match(result.stderr, /warning.*usage.jsonl/);
});

test("implement, review, repair, and run stop with not-prepared and start no claude when issue_digest is missing or not 64 lowercase hex characters", () => {
  const digest = digestOf(ISSUE_REPLY);
  const values: unknown[] = [
    undefined,
    digest.toUpperCase(),
    digest.slice(1),
    `${digest}0`,
    42,
  ];
  for (const value of values) {
    const f = rejected();
    rewriteLaunch(f, ({ issue_digest: _digest, ...rest }) =>
      value === undefined ? rest : { ...rest, issue_digest: value },
    );
    const before = launchRecord(worktreeOf(f));
    fakeRounds(f, { implement: [IMPLEMENTED], repair: [REPAIRED] });
    for (const action of ["implement", "review", "repair", "run"] as const) {
      const out = assertStopped(
        run(f, { action, worktree: worktreeOf(f) }),
        "not-prepared",
      );
      assert.equal(out.action, action, String(value));
    }
    assert.deepEqual(roundCalls(f), [], String(value));
    assert.deepEqual(launchRecord(worktreeOf(f)), before, String(value));
  }
});

test("run stops with disagreement when the repair changes nothing and the rerun proof is still open", () => {
  const f = proofImplemented();
  const unchanged: Turn = {
    reply: {
      session_id: "s-1",
      result: "nothing to change",
      total_cost_usd: 0.25,
      duration_ms: 900,
    },
  };
  fakeRounds(f, {
    independent: [
      {
        reply: shaped("reviewer-1", [
          {
            ...FINDING,
            quote: "",
            proof: testProof(
              "negative.test.ts",
              'test("doubles a negative number", () => expect(double(-1)).toBe(-2));',
            ),
            ...NEGATIVE_INPUT,
          },
        ]),
      },
      { reply: shaped("reviewer-2") },
    ],
    repair: [unchanged, unchanged],
  });
  const out = assertStopped(runLaunch(f), "disagreement") as unknown as {
    required: Record<string, unknown>[];
    steps: Record<string, unknown>[];
  };
  assert.deepEqual(
    out.steps.map((step) => step.action),
    ["review", "repair", "review"],
  );
  assert.deepEqual(
    out.required.map((entry) => entry.key),
    ["1-independent-1"],
  );
});

test("run cannot report local completion when the required check never ran", () => {
  const f = committed();
  const out = assertStopped(
    runLaunch(f, { restrictions: { no_publish: true, check_required: true } }),
    "check-unverified",
    "ask",
  );
  assert.equal(out.verdict, "accepted");
  assertStopped(runLaunch(f), "check-unverified", "ask");
  assertStopped(writeBody(f), "no-publish", "report");
});
