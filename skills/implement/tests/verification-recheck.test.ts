import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import { verify, joinTests } from "../scripts/verification.ts";
import {
  editId,
  sampleTest,
  assertNoReview,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";
import {
  rechecked,
  verified,
  finding,
  draft,
  comparison,
  summary,
} from "./_verification-replies.ts";
import {
  setup,
  twoCorrections,
  passing,
  legacyMatch,
  stubBun,
} from "./_verification.ts";

useLaunchFixture();

const lastVerification = (stopped: Record<string, unknown>) =>
  (
    stopped.summary as {
      last_parallel: {
        verification: { stage: string; reason: string; check_ms: number };
      };
    }
  ).last_parallel.verification;

const mixedErrors =
  'import {test,expect} from "bun:test";test("both",()=>expect(1).toBe(2));Promise.reject(Error("outside"));';

test("independent remeasurement rejects a failure mixed with an error outside tests", () => {
  const { start, worktree } = twoCorrections(mixedErrors, passing);
  assertStopped(start(), "verification-technical");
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

test("integration rejects a failure mixed with an error outside tests", () => {
  const { start, roles } = setup({
    implement: [{ ...IMPLEMENTED, files: { "extra.test.ts": mixedErrors } }],
  });
  const stopped = assertStopped(start(), "verification-technical");
  assert.match(
    String(stopped.detail),
    /Unhandled error outside a testcase in extra.test.ts/,
  );
  assertNoReview(roles());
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
      stubBun(f, '[ "$2" = ./b.test.ts ] && sleep 6');
      const stopped = assertStopped(
        start({ LAUNCH_PROOF_TIMEOUT_MS: "1000" }),
        "verification-technical",
      );
      assert.match(String(stopped.detail), /Timed out/);
      const verification = lastVerification(stopped);
      assert.equal(verification.stage, "execution");
      assert.equal(verification.reason, "test-timeout");
      assert.ok(verification.check_ms >= 900);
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
      stubBun(f);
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
  test(kind + " evidence for A cannot explain B's exit", () => {
    const failing = passing.replace("{}", '{throw Error("failure")}');
    const { start } = twoCorrections(failing, failing, [
      finding(kind, "only A", ["a.test.ts"]),
    ]);
    const stop = assertStopped(start(), "verification-technical");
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
  test("partial skip checks the named correction " + target, () => {
    const path = "boundary.test.ts";
    const file =
      'import test from "node:test";test("other",{skip:true},()=>{});test("ten & below",()=>{});';
    const { start, worktree } = setup({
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
    if (target === "ten & below") assertSucceeded(start());
    else assertStopped(start(), "verification-technical");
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

test("recheck cannot discard missing coverage reported outside findings", () => {
  const { start, resume } = setup({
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
  const problem = assertStopped(start(), "verification-failed");
  assert.match(String(problem.detail), /zero is untested/);
  assert.equal(
    assertStopped(resume(), "verification-failed").detail,
    problem.detail,
  );
});

test("two slots start the original tests while corrected tests are running", () => {
  const { f, start } = twoCorrections(passing, passing);
  stubBun(
    f,
    `
if [ "$2" = ./a.test.ts ]; then
  if grep -q wrong a.test.ts; then
    touch "$LOGS/original"
  else
    while [ ! -f "$LOGS/original" ]; do sleep 0.02; done
  fi
fi`,
  );
  assertSucceeded(
    start({ LAUNCH_TEST_JOBS: "2", LAUNCH_PROOF_TIMEOUT_MS: "2000" }),
  );
});

test("comparison baseline timeout records the check separately from the correction worker", () => {
  const { f, start } = twoCorrections(passing, passing);
  stubBun(f, '[ "$2" = ./a.test.ts ] && grep -q wrong a.test.ts && sleep 6');
  const stopped = assertStopped(
    start({ LAUNCH_PROOF_TIMEOUT_MS: "1000" }),
    "verification-failed",
  );
  assert.match(String(stopped.detail), /Timed out/);
  const verification = lastVerification(stopped);
  assert.equal(verification.stage, "baseline");
  assert.equal(verification.reason, "test-timeout");
  assert.ok(verification.check_ms >= 900);
});

for (const outcome of [
  "resolved",
  "unresolved",
  "base failure",
  "no assessment",
]) {
  test(
    "environment recovery requires an independent disposition and preserves the earlier report: " +
      outcome,
    () => {
      const issue = finding("technical", "runner unavailable", [
        "implementation.test.ts",
      ]);
      const { f, start, resume, worktree, roles } = setup(
        {
          verify: [
            {
              files: { "proof.test.ts": passing },
              reply: draft("v", "proof", [issue]),
            },
            { reply: draft("v2", "unchanged", [issue]) },
          ],
          compare: [
            {
              reply: { session_id: "blocked", result: '{"preflight":"cache"}' },
            },
            rechecked("c", 1, issue),
            rechecked("c2", 1, issue),
            outcome === "unresolved"
              ? rechecked("c3", 1, issue)
              : outcome === "no assessment"
                ? comparison("c3")
                : rechecked("c3"),
          ],
        },
        true,
        ISSUE_REPLY.body,
        outcome === "base failure"
          ? {
              "implementation.test.ts": passing.replace(
                "{}",
                '{throw Error("still broken")}',
              ),
            }
          : undefined,
      );
      rewriteLaunch(f, (stored) => ({ ...stored, check_required: true }));
      assertStopped(start(), "check-environment", "resume");
      assertStopped(resume(), "verification-technical", "resume");
      if (outcome === "base failure" || outcome === "no assessment") {
        const stop = assertStopped(
          resume(),
          "verification-technical",
          "report",
        );
        assert.match(
          String(stop.detail),
          outcome === "base failure"
            ? /still broken/
            : /Account for every concern/,
        );
        assert.equal(
          roles().filter((role) => role === "compare").length,
          outcome === "base failure" ? 3 : 4,
        );
        return;
      }
      if (outcome === "resolved") assertSucceeded(resume());
      else {
        assertStopped(resume(), "verification-technical", "report");
        assertStopped(resume(), "verification-technical", "report");
      }
      const history = (
        launchRecord(worktree).verification as {
          history: {
            recheck: { findings: unknown[] };
            environmentReview: { session_id: string };
            measurements: { path: string; code: number }[];
          };
        }
      ).history;
      assert.deepEqual(
        history.recheck.findings,
        JSON.parse(JSON.stringify([issue])),
      );
      assert.equal(history.environmentReview.session_id, "c3");
      assert.equal(history.measurements[0].path, "implementation.test.ts");
      assert.equal(history.measurements[0].code, 0);
      assert.equal(roles().filter((role) => role === "verify").length, 2);
      assert.equal(roles().filter((role) => role === "compare").length, 4);
    },
  );
}
