/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import { verify, joinTests } from "../scripts/verification.ts";
import {
  editId,
  sampleTest,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  useLaunchFixture,
  worktreeOf,
  writeCommand,
} from "./_launch-fixture.ts";
import {
  rechecked,
  setup,
  verified,
  finding,
  draft,
  comparison,
  correctionPair,
  summary,
  twoCorrections,
  passing,
  legacyMatch,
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
