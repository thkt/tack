import { sha256 } from "../../scripts/launch-state.ts";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  type Turn,
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  commitToBase,
  fakeGh,
  fakeRounds,
  git,
  IMPLEMENTED,
  interceptGit,
  ISSUE_REPLY,
  launchRecord,
  logLines,
  rewriteLaunch,
  roundCalls,
  review,
  run,
  SCOPE_LINE,
  useLaunchFixture,
  startIssue,
  plannedFixture,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";
import {
  assessments,
  rechecked,
  verified,
  finding,
  draft,
  comparison,
  summary,
} from "./_replies.ts";
import {
  boundary,
  limitRecheck,
  setup,
  freshVerification,
  stubBun,
} from "./_verification.ts";

useLaunchFixture();
function assertSequence(roles: string[], ...expected: string[]) {
  assert.deepEqual(
    roles.filter((role) => role !== "implement"),
    expected,
  );
}
function assertRechecked(roles: string[]) {
  assertSequence(roles, "verify", "compare", "verify", "compare");
}

test("verification compares concrete tests without hypotheses and survives implementation failure", () => {
  const { f, worktree, start, resume, roles, read } = freshVerification({
    implement: [{ exit: 1, change: true }, IMPLEMENTED],
  });
  assertStopped(start(), "child-failed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  const prompt = (role: string) =>
    readFileSync(join(f.logs, role + "-0-stdin"), "utf8");
  assert.deepEqual(
    JSON.parse(prompt("verify").split("\n").at(-1)!),
    f.plan.verification,
  );
  const comparison = JSON.parse(prompt("compare").split("\n").at(-1)!);
  assert.equal(comparison.body, ISSUE_REPLY.body);
  assert.equal(comparison.expected, "observable outcome");
  assert.match(comparison.patch, /verify 0/);
  const saved = launchRecord(worktree).verification as {
    history: { original: { patch: string; dir: string } };
  };
  assert.equal(saved.history.original.patch, comparison.patch);
  for (const field of ["patch", "paths", "correctedCases"])
    assert.ok(!(field in saved), field);
  assert.equal(
    existsSync(join(saved.history.original.dir, ".git", "verification.json")),
    false,
  );
  assert.doesNotMatch(prompt("compare"), /wrong hypothesis/);
  assert.match(prompt("implement"), /wrong hypothesis/);
  assertSucceeded(resume());
  assert.equal(launchRecord(worktree).test_comparison, undefined);
  assert.equal(read("result.test.ts"), sampleTest("verify 0"));
  assert.equal(git(worktree, "status", "--porcelain"), "");
  const calls = roles().slice(0, 4);
  assert.equal(calls.filter((role) => role === "implement").length, 2);
  assert.equal(calls.at(-1), "implement");
  assertSequence(calls, "verify", "compare");
  assert.deepEqual(roles().slice(4).sort(), ["independent", "self"]);
});

test("verification failure can retry from base and malformed comparison blocks review", () => {
  const { start, resume, roles } = setup({
    verify: [
      { exit: 1, acceptance: true },
      { acceptance: true, reply: verified },
    ],
    compare: [{ reply: { session_id: "other", result: "CONFLICT boundary" } }],
  });
  assertStopped(start(), "verification-failed");
  assertStopped(resume(), "verification-failed");
  assertSequence(roles(), "verify", "verify", "compare");
});

test("verification conflict preserves both edits without partial application", () => {
  const { start, resume, worktree, read, roles } = setup({
    implement: [
      {
        ...IMPLEMENTED,
        files: { "result.test.ts": sampleTest("implement 0") },
      },
    ],
  });
  assertStopped(start(), "test-conflict");
  assert.equal(read("result.test.ts"), sampleTest("implement 0"));
  const record = launchRecord(worktree).verification as {
    history: { original: { dir: string } };
  };
  assert.equal(
    readFileSync(join(record.history.original.dir, "result.test.ts"), "utf8"),
    sampleTest("verify 0"),
  );
  writeFileSync(join(worktree, "branch.test.ts"), read("result.test.ts"));
  writeFileSync(join(worktree, "result.test.ts"), sampleTest("verify 0"));
  assertSucceeded(resume());
  assert.equal(read("result.test.ts"), sampleTest("verify 0"));
  const calls = roles().slice(0, 3);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assertSequence(calls, "verify", "compare");
  assert.deepEqual(roles().slice(3).sort(), ["independent", "self"]);
});

test("verification rejects Issue drift after implementation without committing either side", () => {
  const issue = { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" };
  const { f, start, resume, worktree, read, roles } = setup({
    implement: [{ ...IMPLEMENTED, issue }],
  });
  assertStopped(start(), "requirements-changed");
  assertStopped(resume(), "requirements-changed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  assert.equal(git(worktree, "rev-parse", "HEAD"), launchRecord(worktree).base);
  const calls = roles();
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assertSequence(calls, "verify", "compare");
  fakeRounds(f, {
    verify: [
      {},
      { files: { "result.spec.ts": sampleTest("verify 1") }, reply: verified },
    ],
    compare: [
      {},
      {
        reply: {
          session_id: "comparison",
          result: JSON.stringify({ reason: "covered", findings: [] }),
        },
      },
    ],
    implement: [{}, IMPLEMENTED],
    reread: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
  });
  const { plan: revised } = plannedFixture(f);
  assertSucceeded(run(f, (revised.next as { args: string[] }).args));
  assert.equal(read("result.spec.ts"), sampleTest("verify 1"));
  assert.equal(launchRecord(worktree).test_comparison, undefined);
  assert.equal(
    (launchRecord(worktree).verification as { issue_digest: string })
      .issue_digest,
    revised.issue_digest,
  );
});

test("verification catches a missed boundary before either review, then checks the integrated fix", () => {
  const { start, worktree, roles, f } = setup(
    {
      verify: [{ acceptance: true, reply: verified }],
      continue: [{ exit: 1 }],
    },
    true,
  );
  assertStopped(start(), "child-failed");
  const testAt = (file: string) =>
    spawnSync(process.execPath, ["test", file], { cwd: worktree }).status;
  assert.equal(testAt("implementation.test.ts"), 0);
  assert.equal(testAt("acceptance.test.ts"), 1);
  const calls = roles();
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assert.equal(calls.at(-1), "continue");
  assertSequence(calls, "verify", "compare", "continue");
  writeFileSync(
    join(worktree, "value.ts"),
    "export const allowed = (n:number) => n <= 10;",
  );
  fakeRounds(f, { continue: [{}, IMPLEMENTED], ...CLEAN_REVIEWS });
  assertSucceeded(run(f, ["resume", worktree]));
  assert.deepEqual(
    (launchRecord(worktree).checks as { outcome: string }[]).map(
      (row) => row.outcome,
    ),
    ["passed"],
  );
  assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  writeFileSync(join(worktree, "package.json"), "{}");
  git(worktree, "commit", "-am", "remove check", "--amend");
  assertStopped(review(f), "check-unverified");
  assert.equal(roles().length, 7);
});

test("mixed verification preserves the reviewed test and reports excluded files before integration", () => {
  const files = {
    "accepted.test.ts": sampleTest("test"),
    "product.ts": "wrong",
    "README.md": "wrong",
  };
  const { start, worktree, read, roles, f } = setup({
    verify: [
      { files, reply: verified },
      { files: { "accepted.test.ts": "clean" }, reply: verified },
    ],
    compare: [0, 1].map(() => ({
      reply: {
        session_id: "other",
        result: JSON.stringify({ reason: "covered", findings: [] }),
      },
    })),
    implement: [{ ...IMPLEMENTED, files: { "implementation.ts": "kept" } }],
  });
  const stopped = assertStopped(start(), "verification-non-test", "resume");
  for (const path of ["product.ts", "README.md"])
    assert.ok(String(stopped.detail).includes(path));
  assert.doesNotMatch(
    readFileSync(join(f.logs, "compare-0-stdin"), "utf8").replace(
      SCOPE_LINE,
      "",
    ),
    /product.ts|README.md/,
  );
  const instruction = readFileSync(join(f.logs, "implement-0-stdin"), "utf8");
  assert.ok(instruction.includes(SCOPE_LINE));
  assert.equal(read("implementation.ts"), "kept");
  assert.equal(read("README.md"), "readme\n");
  for (const path of ["product.ts", "accepted.test.ts"])
    assert.equal(existsSync(join(worktree, path)), false);
  const {
    history: {
      original: { dir },
    },
  } = launchRecord(worktree).verification as {
    history: { original: { dir: string } };
  };
  assert.ok(String(stopped.detail).includes(dir));
  for (const [path, text] of Object.entries(files))
    assert.equal(readFileSync(join(dir, path), "utf8"), text);
  assertSucceeded(run(f, (stopped.next as { args: string[] }).args));
  assert.equal(read("accepted.test.ts"), sampleTest("test"));
  assert.equal(roles().filter((role) => role === "verify").length, 1);
  assert.equal(read("implementation.ts"), "kept");
  assert.equal(roles().filter((role) => role === "implement").length, 1);
  assert.equal(readFileSync(join(dir, "product.ts"), "utf8"), "wrong");
});

test("resume checks the saved patch even when its path list claims only tests", () => {
  const { start, resume, f, read } = setup({
    implement: [{ exit: 1 }, IMPLEMENTED],
  });
  assertStopped(start(), "child-failed");
  rewriteLaunch(f, (stored) => {
    const record = stored.verification as {
      history: { original: { patch: string } };
      body: string;
    };
    const { history } = record;
    history.original.patch = history.original.patch.replaceAll(
      "result.test.ts",
      "other.ts",
    );
    const seal = sha256(
      JSON.stringify([stored.base, stored.issue_digest, record.body, history]),
    );
    return { ...stored, verification: { ...record, seal } };
  });
  const stopped = assertStopped(resume(), "verification-non-test");
  assert.match(String(stopped.detail), /other.ts/);
  assert.equal(read("CHANGE.md"), "implement 1\n");
});

test("a newly agreed Issue resumes a mixed reread without losing earlier work", () => {
  const { start, f, worktree, read } = setup({
    verify: [
      {
        files: { "first.test.ts": sampleTest("original") },
        reply: verified,
      },
      {
        files: {
          "second.spec.ts": sampleTest("new"),
          "source.ts": "invalid",
        },
        reply: verified,
      },
    ],
    compare: [0, 1].map(() => ({
      reply: {
        session_id: "other",
        result: JSON.stringify({ reason: "covered", findings: [] }),
      },
    })),
    reread: [{ ...IMPLEMENTED, files: { "feature.ts": "revised" } }],
    self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
    independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
  });
  assertSucceeded(start());
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  const revised = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  const stopped = assertStopped(
    run(f, (revised.next as { args: string[] }).args),
    "verification-non-test",
    "resume",
  );
  assert.match(String(stopped.detail), /source.ts/);
  assert.equal(read("first.test.ts"), sampleTest("original"));
  assert.equal(read("feature.ts"), "revised");
  for (const path of ["source.ts", "second.spec.ts"])
    assert.equal(existsSync(join(worktree, path)), false);
  const saved = launchRecord(worktree);
  assert.equal(saved.pending_reread, undefined);
  assert.deepEqual((saved.pending_turn as { round: unknown }).round, {
    action: "reread",
  });
  assertSucceeded(run(f, ["resume", worktree]));
  assert.equal(launchRecord(worktree).pending_turn, undefined);
  assert.equal(launchRecord(worktree).pending_reread, undefined);
  assert.equal(read("feature.ts"), "revised");
  assert.equal(read("second.spec.ts"), sampleTest("new"));
  assert.equal(
    roundCalls(f).filter((call) => call.role === "reread").length,
    1,
  );
});

test("explicit continue keeps an interrupted reread for the next resume", () => {
  const { start, resume, f, worktree, roles, read } = setup({
    verify: [
      { files: { "first.test.ts": sampleTest("original") }, reply: verified },
      { files: { "second.spec.ts": sampleTest("new") }, reply: verified },
    ],
    compare: [comparison("other"), comparison("other")],
    reread: [
      { ...IMPLEMENTED, files: { "feature.ts": "revised" } },
      { ...IMPLEMENTED, files: { "feature.ts": "repeated" } },
    ],
    continue: [IMPLEMENTED],
    self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
    independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
  });
  assertSucceeded(start());
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  const revised = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  writeFileSync(join(f.logs, "interrupt-mapping"), "reread");
  assertStopped(
    run(f, (revised.next as { args: string[] }).args),
    "verification-failed",
  );
  assertSucceeded(run(f, ["resume", worktree, "--recover", "continue"]));
  assertSucceeded(resume());
  assert.equal(roles().filter((role) => role === "reread").length, 1);
  assert.equal(read("feature.ts"), "revised");
  const record = launchRecord(worktree);
  assert.equal((record.rereads as unknown[]).length, 1);
  assert.equal(record.pending_turn, undefined);
  assert.equal(record.pending_reread, undefined);
});

function reconsideration(change: Turn = {}, recheck?: Turn) {
  return setup({
    verify: [
      {
        files: { "gap.test.ts": sampleTest("kept") },
        reply: draft("v", "continuous"),
      },
      { ...change, reply: draft("v2", "continuous agreement only") },
    ],
    compare: [comparison("c", summary), ...(recheck ? [recheck] : [])],
  });
}

test("reconsideration keeps a correct test and resumes comparison without recreating the draft", () => {
  const { start, resume, worktree, roles, read } = setup({
    verify: [
      {
        files: { "gap.test.ts": sampleTest("[1,2,4]") },
        reply: draft("v", "continuous"),
      },
      { reply: draft("v2", "continuous agreement only") },
    ],
    compare: [{ exit: 1 }, comparison("c", summary), rechecked("c2")],
  });
  assertStopped(start(), "verification-failed");
  assertSucceeded(resume());
  assert.equal(read("gap.test.ts"), sampleTest("[1,2,4]"));
  assert.partialDeepStrictEqual(launchRecord(worktree).verification, {
    history: {
      original: { expected: "continuous" },
      correction: { expected: "continuous agreement only" },
    },
  });
  const calls = roles().slice(0, 6);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assertSequence(calls, "verify", "compare", "compare", "verify", "compare");
});

test("wrong assertions and missing checks are corrected together, executed and independently rechecked", () => {
  const correct =
    'import { test, expect } from "bun:test"; import { allowed } from "./value"; test("below",()=>expect(allowed(9)).toBe(true));';
  const extra = correct
    .replace("below", "above")
    .replace("allowed(9)", "allowed(11)")
    .replace("true", "false");
  const { start, worktree, read, f } = setup(
    {
      verify: [
        { files: { "gap.test.ts": "wrong" }, reply: draft("v", "no stop") },
        {
          reply: draft("v2", "stop", [], {
            "gap.test.ts": { replace: [correct] },
            "extra.test.ts": { append: extra },
          }),
        },
      ],
      compare: [
        comparison(
          "c",
          finding("test", "gap", ["gap.test.ts"]),
          finding("coverage", "missing case", ["extra.test.ts"]),
        ),
        rechecked("c2", 2),
      ],
    },
    true,
  );
  assertSucceeded(start());
  const correction = readFileSync(join(f.logs, "verify-1-stdin"), "utf8");
  const { edits } = JSON.parse(correction.split("\n").at(-1)!);
  assert.deepEqual(edits.append, ["extra.test.ts"]);
  assert.deepEqual(Object.keys(edits.targets), ["gap.test.ts"]);
  assert.equal(edits.targets["gap.test.ts"][0].text, "wrong");
  const { history } = launchRecord(worktree).verification as {
    history: {
      execution: { code: number; files: { path: string; verified: boolean }[] };
      original: { patch: string };
    };
  };
  assert.equal(history.execution.code, 0);
  assert.deepEqual(
    history.execution.files
      .filter((file) => file.verified)
      .map((file) => file.path),
    ["extra.test.ts", "gap.test.ts"],
  );
  assert.match(history.original.patch, /wrong/);
  assert.equal(read("gap.test.ts"), correct);
  assert.equal(read("extra.test.ts"), extra);
});

test("pre-test ambiguity and missing inputs survive a split recheck and repeated resume", () => {
  const v1 = finding("question", "save or reject require");
  const table = finding("technical", "missing V7–V10 mapping");
  const { start, resume, roles } = setup({
    verify: [
      { reply: draft("v", "no repair", [v1, table]) },
      { reply: draft("v2", "no repair", [v1]) },
    ],
    compare: [comparison("c", table), rechecked("c2", 2, table)],
  });
  for (const attempt of [start, resume, resume]) {
    const problem = assertStopped(attempt(), "verification-conflict", "ask");
    assert.match(String(problem.detail), /save or reject/);
    assert.match(String(problem.detail), /V7–V10/);
  }
  assertRechecked(roles());
});

test("summary corrections cannot replace tests or consume another attempt after interruption", () => {
  const { start, resume, roles } = reconsideration({
    files: { "gap.test.ts": "changed" },
  });
  assertStopped(start(), "verification-failed");
  assertStopped(resume(), "verification-failed");
  assertSequence(roles(), "verify", "compare", "verify");
});

test("missing revisions stay technical while runnable tests are kept", () => {
  const missing = finding(
    "technical",
    "13c4bdf available but not a42c7e9 or old reviews",
  );
  const { start, resume, roles, worktree } = setup({
    verify: [
      {
        files: { "available.test.ts": "available" },
        reply: draft("v", "base only", [missing]),
      },
      { reply: draft("v2", "base only", [missing]) },
    ],
    compare: [comparison("c", missing), rechecked("c2", 1, missing)],
  });
  for (const attempt of [start, resume])
    assertStopped(attempt(), "verification-technical", "report");
  const record = launchRecord(worktree).verification as {
    history: { correction: { patch: string } };
  };
  assert.match(record.history.correction.patch, /available.test.ts/);
  assert.equal(existsSync(join(worktree, "available.test.ts")), false);
  assertRechecked(roles());
});

test("a reused comparison session cannot certify its own correction on resume", () => {
  const { start, resume, roles } = reconsideration({}, comparison("c"));
  assertStopped(start(), "verification-failed");
  assertStopped(resume(), "verification-failed");
  assertRechecked(roles());
});

test("a changed agreement during reconsideration invalidates both judgments", () => {
  const { start, resume, roles } = reconsideration(
    { issue: { ...ISSUE_REPLY, body: "new agreement" } },
    rechecked("c2"),
  );
  assertStopped(start(), "requirements-changed");
  assertStopped(resume(), "requirements-changed");
  assert.ok(
    !roles().some((role) => ["self", "independent", "continue"].includes(role)),
  );
});

test("a missing agreed export can be explained only after remeasurement", () => {
  const path = "limit.test.ts";
  const { start, resume, roles, worktree } = setup(
    {
      verify: [
        { files: { [path]: "wrong" }, reply: draft("v", "limit") },
        {
          reply: draft("v2", "limit is ten", [], {
            [path]: { replace: [boundary] },
          }),
        },
      ],
      compare: [
        comparison("c", finding("test", "limit", [path])),
        limitRecheck(path, "new API", "value.ts lacks the agreed limit export"),
      ],
      implement: [{ exit: 1 }, { exit: 1 }],
    },
    true,
    "## 範囲\n\n- Add a named export limit to value.ts with numeric value 10.",
  );
  const first = assertStopped(start(), "verification-technical", "report");
  assertSequence(roles(), "verify", "compare", "verify");
  const attempts = roles().filter((role) => role === "implement").length;
  assert.ok(attempts <= 1);
  assert.equal(
    (first.next as { condition: string }).condition,
    "runner-remeasurement",
  );
  assertStopped(resume(), "child-failed");
  const calls = roles();
  assert.equal(
    calls.filter((role) => role === "implement").length,
    attempts + 1,
  );
  assertRechecked(calls);
  const { history } = launchRecord(worktree).verification as {
    history: {
      correction: { patch: string };
      execution: { files: { verified: boolean; cases: unknown[] }[] };
    };
  };
  assert.match(history.correction.patch, /import .*limit/);
  assert.equal(history.execution.files[0].verified, false);
  assert.deepEqual(history.execution.files[0].cases, []);
});

test("an unexplained failed rerun cannot be waived by a clean comparison", () => {
  const { start, resume, roles } = setup({
    verify: [
      { files: { "gap.test.ts": "wrong" }, reply: draft("v", "no stop") },
      {
        reply: draft("v2", "stop", [], {
          "gap.test.ts": { replace: ['throw new Error("missing fixture");'] },
        }),
      },
    ],
    compare: [
      comparison("c", finding("test", "gap", ["gap.test.ts"])),
      rechecked("c2"),
    ],
  });
  const stopped = assertStopped(start(), "verification-technical", "report");
  assert.match(String(stopped.detail), /missing fixture/);
  for (const retry of [resume, resume]) {
    const stop = assertStopped(retry(), "verification-technical", "report");
    assert.match(String(stop.detail), /recheck is exhausted/);
    const { execution } = JSON.parse(String(stop.detail));
    assert.equal(execution.discarded.length, 1);
    assert.notDeepEqual(
      execution.files[0].command,
      execution.discarded[0].command,
    );
    for (const attempt of [execution.files[0], execution.discarded[0]]) {
      assert.ok(attempt.command.includes("./gap.test.ts"));
      assert.equal(attempt.code, 1);
      assert.match(attempt.output, /missing fixture/);
    }
  }
  assertRechecked(roles());
});

test("a pre-test conflict still requires reconsideration when the first comparison finds no objection", () => {
  const v9 = finding(
    "question",
    "save or reject waive while the violation continues",
  );
  const { start, resume, roles, worktree } = setup({
    verify: [
      {
        files: { "known.test.ts": "determined" },
        reply: {
          session_id: "v",
          result: JSON.stringify({ conflict: v9.example }),
        },
      },
      { reply: draft("v2", "known case only", [v9]) },
    ],
    compare: [comparison("c"), rechecked("c2")],
  });
  for (const attempt of [start, resume]) {
    const stopped = assertStopped(attempt(), "verification-conflict", "ask");
    assert.ok(String(stopped.detail).includes(v9.example));
  }
  assert.equal(existsSync(join(worktree, "known.test.ts")), false);
  assertRechecked(roles());
});

test("a failed installation records the remaining question and resumes only execution", () => {
  const question = finding("question", "save or reject require");
  const path = "correct.test.ts";
  const { f, start, resume, roles, worktree } = setup(
    {
      verify: [
        { files: { [path]: "wrong" }, reply: draft("v", "known") },
        {
          reply: draft("v2", "known", [question], {
            [path]: {
              replace: ['import test from "node:test"; test("known",()=>{});'],
            },
          }),
        },
      ],
      compare: [
        comparison("c", finding("test", "wrong", [path])),
        rechecked("c2"),
      ],
    },
    true,
  );
  stubBun(
    f,
    'if [ "$1" = install ]; then echo "$PWD" >> "$LOGS/installs"; if [ -f correct.test.ts ]; then echo offline; exit 1; fi; fi',
  );
  const stopped = assertStopped(start(), "verification-conflict", "ask");
  assert.match(String(stopped.detail), /offline/);
  assert.match(String(stopped.detail), /save or reject/);
  const { history } = launchRecord(worktree).verification as {
    history: { correction: { dir: string }; failures: { reason: string }[] };
  };
  assert.match(history.failures[0].reason, /offline/);
  assert.deepEqual(
    logLines(f, "installs").filter((dir) => dir === history.correction.dir),
    [history.correction.dir],
  );
  stubBun(f);
  assertStopped(resume(), "verification-conflict", "ask");
  assertRechecked(roles());
});

test("rejected recheck keeps the actual conflict on resume", () => {
  const { start, resume, roles } = setup({
    verify: [
      { files: { "gap.test.ts": "known" }, reply: draft("v", "known") },
      { reply: draft("v2", "known") },
    ],
    compare: [
      comparison("c", summary),
      {
        reply: {
          session_id: "c2",
          result: JSON.stringify({
            reason: "partial",
            findings: [],
            conflict: "unresolved saving",
          }),
        },
      },
    ],
  });
  const problem = assertStopped(start(), "verification-failed");
  assert.match(String(problem.detail), /unresolved saving/);
  assert.equal(
    assertStopped(resume(), "verification-failed").detail,
    problem.detail,
  );
  assertRechecked(roles());
});

test("a successful return to A repeats verification, integration and review even with the original tree", () => {
  const { f, start, worktree } = setup({});
  assertSucceeded(start());
  const change = (body: string) => {
    fakeGh(f, { ...ISSUE_REPLY, body });
    return startIssue(f);
  };
  fakeRounds(f, {
    verify: [
      {},
      { exit: 1 },
      { files: { "result.test.ts": sampleTest("verify 0") }, reply: verified },
    ],
    compare: [{}, comparison("new")],
    reread: [IMPLEMENTED],
    self: [{}, ...CLEAN_REVIEWS.self],
    independent: [{}, ...CLEAN_REVIEWS.independent],
  });
  assertStopped(change(ISSUE_REPLY.body + " B"), "verification-failed");
  assertSucceeded(change(ISSUE_REPLY.body));
  const record = launchRecord(worktree);
  assert.equal((record.rereads as unknown[]).length, 1);
  assert.equal((record.reviews as unknown[]).length, 2);
});

test("an npm script ignoring the corrected file cannot provide evidence", () => {
  const { f, roles } = freshVerification({
    verify: [
      { files: { "check.test.ts": "wrong" }, reply: draft("v", "known") },
      {
        reply: draft("v2", "known", [], {
          "check.test.ts": { replace: ["corrected"] },
        }),
      },
    ],
    compare: [
      comparison("c", finding("test", "boundary", ["check.test.ts"])),
      {
        reply: {
          session_id: "c2",
          result: JSON.stringify({
            reason: "base",
            expectedFailures: { "check.test.ts": "expected" },
            findings: [],
          }),
        },
      },
    ],
  });
  writeFileSync(join(f.bin, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  commitToBase(f, {
    "package-lock.json": "{}",
    "package.json": JSON.stringify({ scripts: { test: "true" } }),
  });
  assertStopped(startIssue(f), "verification-technical", "report");
  assertStopped(
    run(f, ["resume", worktreeOf(f)]),
    "verification-technical",
    "report",
  );
  assertSequence(roles(), "verify", "compare", "verify");
});

test("a measured assertion failure on the base can be explained on recheck", () => {
  const { start, roles } = setup(
    {
      verify: [
        { files: { "acceptance.test.ts": "wrong" }, reply: draft("v", "deny") },
        {
          reply: draft("v2", "allow", [], {
            "acceptance.test.ts": {
              replace: [
                'import {test,expect} from "bun:test"; import {allowed} from "./value"; test("boundary",()=>expect(allowed(10)).toBe(true));',
              ],
            },
          }),
        },
      ],
      compare: [
        comparison("c", finding("test", "ten", ["acceptance.test.ts"])),
        {
          reply: {
            session_id: "c2",
            result: JSON.stringify({
              reason: "boundary",
              assessments: assessments(),
              expectedFailures: { "acceptance.test.ts": "base denies ten" },
              findings: [],
            }),
          },
        },
      ],
      implement: [{ exit: 1 }],
    },
    true,
  );
  assertStopped(start(), "child-failed");
  assert.ok(roles().includes("implement"));
});

test("test restoration failure before recheck resumes without using another correction", () => {
  const { f, start, resume, roles, read } = reconsideration(
    {},
    rechecked("c2"),
  );
  interceptGit(
    f,
    'case "$PWD" in */verification-*) if [ "$1" = apply ] && [ -f "$LOGS/verify-1-stdin" ]; then exit 1; fi;; esac',
  );
  const stopped = assertStopped(start(), "verification-failed");
  assert.match(String(stopped.detail), /Cannot restore tests/);
  assertSequence(roles(), "verify", "compare", "verify");
  interceptGit(f, "");
  assertSucceeded(resume());
  assert.equal(read("gap.test.ts"), sampleTest("kept"));
  const calls = roles().slice(0, 5);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assertRechecked(calls);
});

test("an entirely undecided agreement remains a question after the second assessment", () => {
  const question = finding("question", "accept or reject input 7");
  const { start, resume, roles } = setup({
    verify: [
      { reply: draft("v", "", [question]) },
      { reply: draft("v2", "", [question]) },
    ],
    compare: [comparison("c", question), rechecked("c2")],
  });
  for (const attempt of [start, resume]) {
    assert.match(
      String(assertStopped(attempt(), "verification-conflict", "ask").detail),
      /input 7/,
    );
  }
  assertRechecked(roles());
});

for (const failure of [{ exit: 1 }, comparison("v2")]) {
  test(
    "recheck failure retains the unresolved decision " +
      JSON.stringify(failure),
    () => {
      const question = finding("question", "V1 save versus reject");
      const { start, resume, roles } = setup({
        verify: [
          { files: { "known.test.ts": "valid" }, reply: verified },
          { reply: draft("v2", "known", [question]) },
        ],
        compare: [comparison("c", summary), failure, comparison("recovered")],
      });
      const retry = "exit" in failure;
      const stop = retry
        ? assertStopped(start(), "verification-technical", "resume")
        : assertStopped(start(), "verification-conflict", "ask");
      assert.match(String(stop.detail), /V1 save versus reject/);
      const resumed = assertStopped(resume(), "verification-conflict", "ask");
      assert.match(String(resumed.detail), /V1 save versus reject/);
      if (!retry) {
        assert.match(String(stop.detail), /technical/);
        assert.equal(resumed.detail, stop.detail);
      }
      assert.equal(
        roles().filter((role) => role === "compare").length,
        retry ? 3 : 2,
      );
    },
  );
}

const formatBase = {
  "skills/prior.test.ts": "// keep  spacing\n",
  "package.json": JSON.stringify({
    scripts: {
      format: "bun fmt --no-script bin skills",
      "format:check": "bun run format --check",
    },
  }),
};

test("formatter errors stop before comparison and integration", () => {
  const { start, roles } = setup(
    {
      verify: [
        { files: { "skills/broken.test.ts": "const = ;" }, reply: verified },
      ],
    },
    false,
    ISSUE_REPLY.body,
    formatBase,
  );
  const result = assertStopped(start(), "verification-failed");
  assert.match(String(result.detail), /Cannot format independent tests/);
  assert.ok(!roles().includes("compare"));
  assert.ok(!roles().includes("mapping"));
});

test("review and integration receive formatted new tests only inside Bun formatter roots", () => {
  const raw =
    'import {test,expect} from "bun:test";test("help",()=>expect(1).toBe(1));\n';
  const existing = formatBase["skills/prior.test.ts"];
  const { f, start, read } = setup(
    {
      verify: [
        {
          files: {
            "skills/help.test.ts": raw,
            "skills/prior.test.ts": existing + raw,
            "outside.test.ts": raw,
          },
          reply: verified,
        },
      ],
    },
    false,
    ISSUE_REPLY.body,
    formatBase,
  );
  assertSucceeded(start());
  const { patch } = JSON.parse(
    readFileSync(join(f.logs, "compare-0-stdin"), "utf8").split("\n").at(-1)!,
  );
  assert.match(patch, /\+test\("help", \(\) => expect\(1\).toBe\(1\)\);/);
  assert.equal(
    read("skills/help.test.ts"),
    'import { test, expect } from "bun:test";\ntest("help", () => expect(1).toBe(1));\n',
  );
  assert.equal(read("skills/prior.test.ts"), existing + raw);
  assert.equal(read("outside.test.ts"), raw);
});
