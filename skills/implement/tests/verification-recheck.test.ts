/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  sampleTest,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  launchRecord,
  useLaunchFixture,
  writeCommand,
} from "./_launch-fixture.ts";
import {
  rechecked,
  verified,
  finding,
  draft,
  comparison,
  correctionPair,
  summary,
  twoCorrections,
  passing,
} from "./_verification.ts";
import { judged } from "./_judgment.ts";

useLaunchFixture();

const mixedErrors =
  'import {test,expect} from "bun:test";test("both",()=>expect(1).toBe(2));Promise.reject(Error("outside"));';

test("independent remeasurement rejects a failure mixed with an error outside tests", async () => {
  const { start, worktree } = judged(...correctionPair(mixedErrors, passing));
  assertStopped(await start(), "verification-technical");
  const verification = launchRecord(worktree).verification as {
    history: { execution: { files: { path: string; verified: boolean }[] } };
  };
  assert.equal(
    verification.history.execution.files.find(
      (file) => file.path === "a.test.ts",
    )?.verified,
    false,
  );
});

test("integration rejects a failure mixed with an error outside tests", async () => {
  const { start } = judged({
    implement: [{ ...IMPLEMENTED, files: { "extra.test.ts": mixedErrors } }],
  });
  const stopped = assertStopped(await start(), "verification-technical");
  assert.match(
    String(stopped.detail),
    /Unhandled error outside a testcase in extra.test.ts/,
  );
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

for (const kind of ["technical", "test"]) {
  test(kind + " evidence for A cannot explain B's exit", async () => {
    const failing = passing.replace("{}", '{throw Error("failure")}');
    const { start } = judged(
      ...correctionPair(failing, failing, [
        finding(kind, "only A", ["a.test.ts"]),
      ]),
    );
    const stop = assertStopped(await start(), "verification-technical");
    assert.match(String(stop.detail), /only A/);
    assert.match(String(stop.detail), /b.test.ts/);
  });
}

for (const target of ["ten & below", "other", "absent"]) {
  test("partial skip checks the named correction " + target, async () => {
    const path = "boundary.test.ts";
    const file =
      'import test from "node:test";test("other",{skip:true},()=>{});test("ten & below",()=>{});';
    const { start, worktree } = judged({
      verify: [
        { files: { [path]: "wrong" }, reply: verified },
        {
          files: { [path]: file },
          reply: {
            session_id: "v2",
            result: JSON.stringify({
              expected: "ten & below",
              findings: [],
              correctedCases: { [path]: [target] },
            }),
          },
        },
      ],
      compare: [
        comparison("c", finding("test", "ten & below", [path])),
        rechecked("c2"),
      ],
    });
    if (target === "ten & below") assertSucceeded(await start());
    else assertStopped(await start(), "verification-technical");
    const { history } = launchRecord(worktree).verification as {
      history: { execution: { files: { cases: unknown[] }[] } };
    };
    assert.deepEqual(history.execution.files[0].cases, [
      {
        name: "other",
        suite: "",
        assertions: "0",
        skipped: true,
        failed: false,
      },
      {
        name: "ten & below",
        suite: "",
        assertions: "0",
        skipped: false,
        failed: false,
      },
    ]);
  });
}

test("recheck cannot discard missing coverage reported outside findings", async () => {
  const { start, resume } = judged({
    verify: [
      { files: { "ten.test.ts": "known" }, reply: verified },
      { reply: draft("v2", "ten") },
    ],
    compare: [
      comparison("c", summary),
      {
        reply: {
          session_id: "c2",
          result: JSON.stringify({
            reason: "ten covered",
            findings: [],
            missingCoverage: [
              { path: "ten.test.ts", reason: "zero is untested" },
            ],
          }),
        },
      },
    ],
  });
  const problem = assertStopped(await start(), "verification-failed");
  assert.match(String(problem.detail), /zero is untested/);
  assert.equal(
    assertStopped(await resume(), "verification-failed").detail,
    problem.detail,
  );
});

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

test("wrong assertions and missing checks are corrected together, executed and independently rechecked", async () => {
  const correct =
    'import { test, expect } from "bun:test"; import { allowed } from "./value"; test("below",()=>expect(allowed(9)).toBe(true));';
  const extra = correct
    .replace("below", "above")
    .replace("allowed(9)", "allowed(11)")
    .replace("true", "false");
  const { start, worktree, read } = judged(
    {
      verify: [
        { files: { "gap.test.ts": "wrong" }, reply: draft("v", "no stop") },
        {
          files: { "gap.test.ts": correct, "extra.test.ts": extra },
          reply: draft("v2", "stop"),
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
  assertSucceeded(await start());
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

test("pre-test ambiguity and missing inputs survive a split recheck and repeated resume", async () => {
  const v1 = finding("question", "save or reject require");
  const table = finding("technical", "missing V7–V10 mapping");
  const { start, resume, roles } = judged({
    verify: [
      { reply: draft("v", "no repair", [v1, table]) },
      { reply: draft("v2", "no repair", [v1]) },
    ],
    compare: [comparison("c", table), rechecked("c2", 2, table)],
  });
  for (const result of [await start(), await resume(), await resume()]) {
    const problem = assertStopped(result, "verification-conflict", "ask");
    assert.match(String(problem.detail), /save or reject/);
    assert.match(String(problem.detail), /V7–V10/);
  }
  assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);
});

test("summary corrections cannot replace tests or consume another attempt after interruption", async () => {
  const { start, resume, roles } = judged({
    verify: [
      {
        files: { "gap.test.ts": sampleTest("kept") },
        reply: draft("v", "continuous"),
      },
      {
        files: { "gap.test.ts": "changed" },
        reply: draft("v2", "continuous agreement only"),
      },
    ],
    compare: [comparison("c", summary)],
  });
  assertStopped(await start(), "verification-failed");
  assertStopped(await resume(), "verification-failed");
  assert.deepEqual(roles(), ["verify", "compare", "verify"]);
});

test("missing revisions stay technical while runnable tests are kept", async () => {
  const missing = finding(
    "technical",
    "13c4bdf available but not a42c7e9 or old reviews",
  );
  const { start, resume, roles, worktree } = judged({
    verify: [
      {
        files: { "available.test.ts": "available" },
        reply: draft("v", "base only", [missing]),
      },
      { reply: draft("v2", "base only", [missing]) },
    ],
    compare: [comparison("c", missing), rechecked("c2", 1, missing)],
  });
  for (const reply of [await start(), await resume()])
    assertStopped(reply, "verification-technical", "report");
  const record = launchRecord(worktree).verification as {
    history: { correction: { patch: string } };
  };
  assert.match(record.history.correction.patch, /available.test.ts/);
  assert.equal(existsSync(join(worktree, "available.test.ts")), false);
  assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);
});

test("a reused comparison session cannot certify its own correction on resume", async () => {
  const { start, resume, roles } = judged({
    verify: [
      {
        files: { "gap.test.ts": sampleTest("kept") },
        reply: draft("v", "continuous"),
      },
      { reply: draft("v2", "continuous agreement only") },
    ],
    compare: [comparison("c", summary), comparison("c")],
  });
  assertStopped(await start(), "verification-failed");
  assertStopped(await resume(), "verification-failed");
  assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);
});

test("an unexplained failed rerun cannot be waived by a clean comparison", async () => {
  const { start, resume, roles } = judged({
    verify: [
      { files: { "gap.test.ts": "wrong" }, reply: draft("v", "no stop") },
      {
        files: { "gap.test.ts": 'throw new Error("missing fixture");' },
        reply: draft("v2", "stop"),
      },
    ],
    compare: [
      comparison("c", finding("test", "gap", ["gap.test.ts"])),
      rechecked("c2"),
    ],
  });
  const stopped = assertStopped(
    await start(),
    "verification-technical",
    "report",
  );
  assert.match(String(stopped.detail), /missing fixture/);
  for (const result of [await resume(), await resume()]) {
    const stop = assertStopped(result, "verification-technical", "report");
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
  assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);
});

test("a pre-test conflict still requires reconsideration when the first comparison finds no objection", async () => {
  const v9 = finding(
    "question",
    "save or reject waive while the violation continues",
  );
  const { start, resume, roles, worktree } = judged({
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
  for (const result of [await start(), await resume()]) {
    const stopped = assertStopped(result, "verification-conflict", "ask");
    assert.ok(String(stopped.detail).includes(v9.example));
  }
  assert.equal(existsSync(join(worktree, "known.test.ts")), false);
  assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);
});

test("a failed installation records the remaining question and resumes only execution", async () => {
  const question = finding("question", "save or reject require");
  const path = "correct.test.ts";
  const { f, start, resume, roles, worktree } = judged(
    {
      verify: [
        { files: { [path]: "wrong" }, reply: draft("v", "known") },
        {
          files: {
            [path]: 'import test from "node:test"; test("known",()=>{});',
          },
          reply: draft("v2", "known", [question]),
        },
      ],
      compare: [
        comparison("c", finding("test", "wrong", [path])),
        rechecked("c2"),
      ],
    },
    true,
  );
  const bun = join(f.bin, "bun");
  const script = readFileSync(bun, "utf8");
  writeCommand(
    bun,
    script.replace(
      "&& exit 0",
      '&& [ -f correct.test.ts ] && { echo offline; exit 1; }\n[ "$1" = install ] && exit 0',
    ),
  );
  const stopped = assertStopped(await start(), "verification-conflict", "ask");
  assert.match(String(stopped.detail), /offline/);
  assert.match(String(stopped.detail), /save or reject/);
  assert.match(JSON.stringify(launchRecord(worktree).verification), /offline/);
  writeCommand(bun, script);
  assertStopped(await resume(), "verification-conflict", "ask");
  assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);
});

test("rejected recheck keeps the actual conflict on resume", async () => {
  const { start, resume, roles } = judged({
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
  const problem = assertStopped(await start(), "verification-failed");
  assert.match(String(problem.detail), /unresolved saving/);
  assert.equal(
    assertStopped(await resume(), "verification-failed").detail,
    problem.detail,
  );
  assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);
});

test("an entirely undecided agreement remains a question after the second assessment", async () => {
  const question = finding("question", "accept or reject input 7");
  const { start, resume, roles } = judged({
    verify: [
      { reply: draft("v", "", [question]) },
      { reply: draft("v2", "", [question]) },
    ],
    compare: [comparison("c", question), rechecked("c2")],
  });
  for (const result of [await start(), await resume()]) {
    assert.match(
      String(assertStopped(result, "verification-conflict", "ask").detail),
      /input 7/,
    );
  }
  assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);
});

for (const failure of [{ exit: 1 }, comparison("v2")]) {
  test(
    "recheck failure retains the unresolved decision " +
      JSON.stringify(failure),
    async () => {
      const question = finding("question", "V1 save versus reject");
      const { start, resume, roles } = judged({
        verify: [
          { files: { "known.test.ts": "valid" }, reply: verified },
          { reply: draft("v2", "known", [question]) },
        ],
        compare: [comparison("c", summary), failure, comparison("recovered")],
      });
      const retry = "exit" in failure;
      const stop = retry
        ? assertStopped(await start(), "verification-technical", "resume")
        : assertStopped(await start(), "verification-conflict", "ask");
      assert.match(String(stop.detail), /V1 save versus reject/);
      const resumed = assertStopped(
        await resume(),
        "verification-conflict",
        "ask",
      );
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
