/// <reference types="node" />
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import { joinTests, verify } from "../scripts/verification.ts";
import {
  editId,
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
  rewriteLaunch,
  roundCalls,
  run,
  SCOPE_LINE,
  useLaunchFixture,
  worktreeOf,
  writeCommand,
} from "./_launch-fixture.ts";
import {
  legacyMatch,
  limitEvidence,
  assessments,
  rechecked,
  setup,
  verified,
  finding,
  draft,
  comparison,
  summary,
  passing,
  twoCorrections,
} from "./_verification.ts";

useLaunchFixture();

test("verification compares concrete tests without hypotheses and survives implementation failure", () => {
  const { f, plan, worktree, start, resume, roles, read } = setup({
    implement: [{ exit: 1, change: true }, IMPLEMENTED],
  });
  assertStopped(start(), "child-failed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  const prompt = (role: string) =>
    readFileSync(join(f.logs, role + "-0-stdin"), "utf8");
  assert.deepEqual(
    JSON.parse(prompt("verify").split("\n").at(-1)!),
    plan.verification,
  );
  const comparison = JSON.parse(prompt("compare").split("\n").at(-1)!);
  assert.equal(comparison.body, ISSUE_REPLY.body);
  assert.equal(comparison.expected, "observable outcome");
  assert.match(comparison.patch, /verify 0/);
  assert.doesNotMatch(prompt("compare"), /wrong hypothesis/);
  assert.match(prompt("implement"), /wrong hypothesis/);
  assertSucceeded(resume());
  assert.equal(launchRecord(worktree).test_comparison, undefined);
  assert.equal(read("result.test.ts"), sampleTest("verify 0"));
  assert.equal(git(worktree, "status", "--porcelain"), "");
  const calls = roles().slice(0, 4);
  assert.equal(calls.filter((role) => role === "implement").length, 2);
  assert.equal(calls.at(-1), "implement");
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "compare"],
  );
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
  assert.deepEqual(
    roles().filter((role) => role !== "implement"),
    ["verify", "verify", "compare"],
  );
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
  const record = launchRecord(worktree).verification as { dir: string };
  assert.equal(
    readFileSync(join(record.dir, "result.test.ts"), "utf8"),
    sampleTest("verify 0"),
  );
  writeFileSync(join(worktree, "branch.test.ts"), read("result.test.ts"));
  writeFileSync(join(worktree, "result.test.ts"), sampleTest("verify 0"));
  assertSucceeded(resume());
  assert.equal(read("result.test.ts"), sampleTest("verify 0"));
  const calls = roles().slice(0, 3);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "compare"],
  );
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
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "compare"],
  );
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
  const revised = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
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
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "compare", "continue"],
  );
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
  assertStopped(
    run(f, ["resume", worktree, "--recover", "review"]),
    "check-unverified",
  );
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
    const record = stored.verification as { patch: string };
    return {
      ...stored,
      verification: {
        ...record,
        patch: record.patch.replaceAll("result.test.ts", "other.ts"),
      },
    };
  });
  const stopped = assertStopped(resume(), "verification-non-test");
  assert.match(String(stopped.detail), /other.ts/);
  assert.equal(read("CHANGE.md"), "implement 1\n");
});

for (const legacy of [false, true])
  test(
    "a newly agreed Issue resumes a mixed reread without losing earlier work, legacy=" +
      legacy,
    () => {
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
        independent: [
          ...CLEAN_REVIEWS.independent,
          ...CLEAN_REVIEWS.independent,
        ],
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
      if (legacy)
        rewriteLaunch(f, ({ pending_turn, ...record }) => ({
          ...record,
          pending_reread: { ...(pending_turn as object), round: undefined },
        }));
      assertSucceeded(run(f, ["resume", worktree]));
      assert.equal(launchRecord(worktree).pending_turn, undefined);
      assert.equal(launchRecord(worktree).pending_reread, undefined);
      assert.equal(read("feature.ts"), "revised");
      assert.equal(read("second.spec.ts"), sampleTest("new"));
      assert.equal(
        roundCalls(f).filter((call) => call.role === "reread").length,
        1,
      );
    },
  );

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
  const record = launchRecord(worktree).verification as {
    history: {
      original: { expected: string };
      correction: { expected: string };
    };
  };
  assert.equal(record.history.original.expected, "continuous");
  assert.equal(record.history.correction.expected, "continuous agreement only");
  const calls = roles().slice(0, 6);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "compare", "compare", "verify", "compare"],
  );
});

test("a changed agreement during reconsideration invalidates both judgments", () => {
  const { start, resume, roles } = setup({
    verify: [
      {
        files: { "gap.test.ts": sampleTest("kept") },
        reply: draft("v", "continuous"),
      },
      {
        issue: { ...ISSUE_REPLY, body: "new agreement" },
        reply: draft("v2", "continuous agreement only"),
      },
    ],
    compare: [comparison("c", summary), rechecked("c2")],
  });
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
          files: {
            [path]:
              'import {test,expect} from "bun:test"; import {limit} from "./value"; test("limit",()=>expect(limit).toBe(10));',
          },
          reply: draft("v2", "limit is ten"),
        },
      ],
      compare: [
        comparison("c", finding("test", "limit", [path])),
        {
          reply: {
            session_id: "c2",
            result: JSON.stringify({
              reason: "new API",
              outsideEvidence: limitEvidence(path),
              assessments: assessments(),
              expectedFailures: {
                [path]: "value.ts lacks the agreed limit export",
              },
              findings: [],
            }),
          },
        },
      ],
      implement: [{ exit: 1 }, { exit: 1 }],
    },
    true,
    "## 範囲\n\n- Add a named export limit to value.ts with numeric value 10.",
  );
  const first = assertStopped(start(), "verification-technical", "report");
  assert.deepEqual(
    roles().filter((role) => role !== "implement"),
    ["verify", "compare", "verify"],
  );
  const attempts = roles().filter((role) => role === "implement").length;
  assert.ok(attempts <= 1);
  assert.match((first.next as { instruction: string }).instruction, /resume/);
  assertStopped(resume(), "child-failed");
  const calls = roles();
  assert.equal(
    calls.filter((role) => role === "implement").length,
    attempts + 1,
  );
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "compare", "verify", "compare"],
  );
  const { history, patch } = launchRecord(worktree).verification as {
    history: {
      execution: { files: { verified: boolean; cases: unknown[] }[] };
    };
    patch: string;
  };
  assert.match(patch, /import .*limit/);
  assert.equal(history.execution.files[0].verified, false);
  assert.deepEqual(history.execution.files[0].cases, []);
});

test("a successful return to A repeats verification, integration and review even with the original tree", () => {
  const { f, start, worktree } = setup({});
  assertSucceeded(start());
  const change = (body: string) => {
    fakeGh(f, { ...ISSUE_REPLY, body });
    const plan = assertSucceeded(
      run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
    );
    return run(f, (plan.next as { args: string[] }).args);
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
  const { f, roles } = setup({
    verify: [
      { files: { "check.test.ts": "wrong" }, reply: draft("v", "known") },
      { files: { "check.test.ts": "corrected" }, reply: draft("v2", "known") },
    ],
    compare: [
      comparison("c", finding("test", "boundary", ["check.test.ts"])),
      {
        reply: {
          session_id: "c2",
          result: JSON.stringify({
            reason: "base",
            expectedFailure: "expected",
            findings: [],
          }),
        },
      },
    ],
  });
  writeCommand(join(f.bin, "npm"), "#!/bin/sh\nexit 0\n");
  commitToBase(f, {
    "package-lock.json": "{}",
    "package.json": JSON.stringify({ scripts: { test: "true" } }),
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertStopped(
    run(f, (plan.next as { args: string[] }).args),
    "verification-technical",
    "report",
  );
  assertStopped(
    run(f, ["resume", worktreeOf(f)]),
    "verification-technical",
    "report",
  );
  assert.deepEqual(
    roles().filter((role) => role !== "implement"),
    ["verify", "compare", "verify"],
  );
});

test("a measured assertion failure on the base can be explained on recheck", () => {
  const { start, roles } = setup(
    {
      verify: [
        { files: { "acceptance.test.ts": "wrong" }, reply: draft("v", "deny") },
        { acceptance: true, reply: draft("v2", "allow") },
      ],
      compare: [
        comparison("c", finding("test", "ten", ["acceptance.test.ts"])),
        {
          reply: {
            session_id: "c2",
            result: JSON.stringify({
              reason: "boundary",
              assessments: assessments(),
              expectedFailure: "base denies ten",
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

test("checkout failure before recheck resumes without using another correction", () => {
  const { f, start, resume, roles, read } = setup({
    verify: [
      {
        files: { "gap.test.ts": sampleTest("kept") },
        reply: draft("v", "continuous"),
      },
      { reply: draft("v2", "continuous agreement only") },
    ],
    compare: [comparison("c", summary), rechecked("c2")],
  });
  interceptGit(
    f,
    'if [ "$1" = checkout ] && [ -f "$LOGS/verify-1-stdin" ]; then exit 1; fi',
  );
  assertStopped(start(), "verification-failed");
  interceptGit(f, "");
  assertSucceeded(resume());
  assert.equal(read("gap.test.ts"), sampleTest("kept"));
  const calls = roles().slice(0, 5);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "compare", "verify", "compare"],
  );
});

for (const timedOut of [false, true]) {
  test(
    "interrupted integration keeps the complete log outside stdout, timedOut=" +
      timedOut,
    () => {
      const path = "interrupted.test.ts";
      const source = `console.error("begin:" + "x".repeat(300000) + ":end");
      await Bun.sleep(100);
      ${timedOut ? "await Bun.sleep(30000);" : 'process.kill(process.pid, "SIGTERM");'}`;
      const { start, resume } = setup({
        implement: [{ ...IMPLEMENTED, files: { [path]: source } }],
      });
      const check = (result: ReturnType<typeof start>) => {
        const { detail } = assertStopped(result, "verification-technical");
        assert.ok(result.stdout.length < 20000, String(result.stdout.length));
        const diagnostic = JSON.parse(
          String(detail).slice(String(detail).indexOf("{")),
        );
        assert.equal(diagnostic.path, path);
        assert.equal(diagnostic.stage, "implementation");
        assert.equal(diagnostic.timedOut, timedOut);
        if (!timedOut) assert.equal(diagnostic.signal, "SIGTERM");
        const original = readFileSync(diagnostic.log, "utf8");
        assert.ok(original.includes("begin:" + "x".repeat(300000) + ":end"));
        assert.ok(
          diagnostic.tail.length <= 6000 && diagnostic.tail.includes(":end"),
        );
        return diagnostic.log;
      };
      const first = check(start({ LAUNCH_PROOF_TIMEOUT_MS: "6000" }));
      if (!timedOut) {
        const original = readFileSync(first, "utf8");
        assert.notEqual(check(resume()), first);
        assert.equal(readFileSync(first, "utf8"), original);
      }
    },
  );
}

test("legacy review cannot bypass interrupted direct assessment", () => {
  const { f, start, resume } = setup({
    compare: [comparison("c"), { exit: 1 }, { exit: 1 }],
  });
  assertSucceeded(start());
  legacyMatch(f);
  assertStopped(resume(), "verification-failed");
  assertStopped(resume(), "verification-failed");
  assert.match(
    readFileSync(join(f.logs, "compare-2-stdin"), "utf8"),
    /result.test.ts/,
  );
});

for (const wrong of [false, true]) {
  test(
    "legacy summary match requires direct comparison, wrong=" + wrong,
    () => {
      const { start, resume, roles, f, read } = setup({
        verify: [
          {
            files: { "ten.test.ts": sampleTest(String(!wrong)) },
            reply: verified,
          },
          { exit: 1 },
        ],
        compare: [
          comparison("c"),
          wrong
            ? comparison("fresh", {
                ...finding("test", "ten", ["ten.test.ts"]),
                targets: [
                  {
                    path: "ten.test.ts",
                    name: "false",
                    id: editId(
                      "ten.test.ts",
                      sampleTest("false"),
                      'test("false", () => {});',
                    ),
                    replacement: null,
                  },
                ],
              })
            : comparison("fresh"),
        ],
        implement: [{ exit: 1 }, IMPLEMENTED],
      });
      assertStopped(start(), "child-failed");
      legacyMatch(f);
      assert.ok(joinTests(preparedAt(worktreeOf(f))!, "worker"));
      if (wrong) assertStopped(resume(), "verification-technical", "resume");
      else {
        assertSucceeded(resume());
        assert.equal(read("ten.test.ts"), sampleTest("true"));
      }
      assert.match(
        readFileSync(join(f.logs, "compare-1-stdin"), "utf8"),
        /ten.test.ts/,
      );
      assert.equal(
        roles()
          .slice(3)
          .find((role) => role !== "implement"),
        "compare",
      );
    },
  );
}

test("mixed draft stays out of all comparison and correction inputs", async () => {
  const { start, worktree } = setup({ verify: [{ exit: 1 }] });
  assertStopped(start(), "verification-failed");
  let count = 0;
  const assess = () =>
    verify(preparedAt(worktree)!, ISSUE_REPLY.body, async (dir, prompt) => {
      if (++count === 1) {
        writeFileSync(join(dir, "README.md"), "private edit");
        writeFileSync(join(dir, "product.ts"), "private change");
        writeFileSync(join(dir, "ten.test.ts"), "independent");
        return verified;
      }
      assert.equal(readFileSync(join(dir, "README.md"), "utf8"), "readme\n");
      assert.equal(existsSync(join(dir, "product.ts")), false);
      assert.equal(
        readFileSync(join(dir, "ten.test.ts"), "utf8"),
        "independent",
      );
      assert.doesNotMatch(prompt, /private edit|private change|product\.ts/);
      if (count === 2) return comparison("c", summary).reply;
      return count === 3 ? draft("v2", "complete") : rechecked("c2").reply;
    });
  assert.equal((await assess())?.reason, "verification-non-test");
  assert.equal(await assess(), null);
  assert.equal(count, 4);
});

for (const skipped of [true, false]) {
  test(
    "partial execution resumes at the interrupted file, skipped=" + skipped,
    () => {
      const { f, start, resume, worktree, roles } = twoCorrections(
        skipped ? passing.replace("()=>", "{skip:true},()=>") : passing,
        passing,
      );
      const bun = join(f.bin, "bun");
      const script = readFileSync(bun, "utf8");
      writeCommand(
        bun,
        script.replace("exec ", '[ "$2" = ./b.test.ts ] && sleep 6\nexec '),
      );
      const stopped = assertStopped(
        start({ LAUNCH_PROOF_TIMEOUT_MS: "1000" }),
        "verification-technical",
      );
      assert.match(String(stopped.detail), /Timed out/);
      const run = (
        stopped.parallel_runs as {
          verification: { stage: string; reason: string; check_ms: number };
        }[]
      )[0]!;
      assert.equal(run.verification.stage, "execution");
      assert.equal(run.verification.reason, "test-timeout");
      assert.ok(run.verification.check_ms >= 900);
      assert.match(String(stopped.detail), /b.test.ts/);
      if (skipped) assert.match(String(stopped.detail), /a.test.ts/);
      const files = () =>
        (
          launchRecord(worktree).verification as {
            history: { execution: { files: unknown[] } };
          }
        ).history.execution.files;
      const first = files();
      assert.equal(first.length, 1);
      writeCommand(bun, script);
      if (skipped) assertStopped(resume(), "verification-technical");
      else assertSucceeded(resume());
      assert.equal(files().length, 2);
      if (skipped) {
        assert.notDeepEqual(files()[0], first[0]);
        assert.equal(roles().filter((role) => role === "compare").length, 1);
      } else assert.deepEqual(files()[0], first[0]);
    },
  );
}

test("comparison baseline timeout records the check separately from the correction worker", () => {
  const { f, start } = twoCorrections(passing, passing);
  const bun = join(f.bin, "bun");
  writeCommand(
    bun,
    readFileSync(bun, "utf8").replace(
      "exec ",
      '[ "$2" = ./a.test.ts ] && grep -q wrong a.test.ts && sleep 6\nexec ',
    ),
  );
  const stopped = assertStopped(
    start({ LAUNCH_PROOF_TIMEOUT_MS: "1000" }),
    "verification-failed",
  );
  assert.match(String(stopped.detail), /Timed out/);
  const [run] = stopped.parallel_runs as {
    verification: { stage: string; reason: string; check_ms: number };
  }[];
  assert.equal(run.verification.stage, "baseline");
  assert.equal(run.verification.reason, "test-timeout");
  assert.ok(run.verification.check_ms >= 900);
});
