/// <reference types="node" />
import assert from "node:assert/strict";
import { stubBun } from "./_verification.ts";
import test from "node:test";
import { rangesOf } from "../scripts/correction-sites.ts";
import {
  editId,
  useLaunchFixture,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  launchRecord,
  assertNoReview,
} from "./_launch-fixture.ts";
import {
  assessments,
  verified,
  finding,
  draft,
  comparison,
  limitPath,
  ordinaryLimit,
  limitSuite,
  limitCoverage,
} from "./_verification-replies.ts";
import {
  limitEvidence,
  setup,
  limitSource,
  numbersPath,
} from "./_verification.ts";

useLaunchFixture();
test("a dynamic suite ends at its own argument and template prefixes bind the correct case", () => {
  const original =
    'for (const s of ["x"]) describe("s" + s, () => { test("b", () => { expect(1).toBe(2); }); test(`a ${s}`, () => expect(2).toBe(2)); });';
  const first = {
    path: numbersPath,
    suite: "sx",
    name: "b",
    id: editId(numbersPath, original, "expect(1).toBe(2)"),
  };
  const second = {
    ...first,
    name: "a x",
    id: editId(numbersPath, original, "expect(2).toBe(2)"),
  };
  const ranges = rangesOf(numbersPath, original, [first, second]);
  assert.ok(Array.isArray(ranges));
  assert.deepEqual(
    ranges.map(({ start, end }) => original.slice(start, end)),
    ["expect(1).toBe(2)", "expect(2).toBe(2)"],
  );
  assert.match(
    JSON.stringify(
      rangesOf(numbersPath, original, [{ ...second, name: "b x" }]),
    ),
    /case or operation mismatch/,
  );
});

for (const mode of ["runs", "returns", "unexplained"]) {
  test(
    "argument exception requires evidence and a joined assertion " + mode,
    () => {
      const path = "parse.test.ts";
      const fragment = 'assert.throws(()=>parse(""))';
      const original = `import {test} from "bun:test"; import assert from "node:assert/strict"; import {allowed} from "./value";
const parse = (s:string) => { if (!s && !allowed(10)) throw Error("empty"); return Number(s); };
test("empty",()=>{ if (allowed(11)) return; ${fragment}; });`;
      const corrected = original.replace(fragment, 'assert.equal(parse(""),0)');
      const target = {
        path,
        name: "empty",
        id: editId(path, original, fragment),
      };
      const { start, roles } = setup(
        {
          verify: [
            { files: { [path]: original }, reply: verified },
            { files: { [path]: corrected }, reply: draft("v2", "empty") },
          ],
          compare: [
            comparison("c", {
              ...finding("test", "empty", [path]),
              targets: [target],
            }),
            {
              reply: {
                session_id: "c2",
                result: JSON.stringify({
                  reason: "empty",
                  assessments: assessments(),
                  findings: [],
                  ...(mode !== "unexplained" && {
                    expectedFailures: {
                      [path]: "base throws on empty input before equal",
                    },
                  }),
                }),
              },
            },
          ],
          implement: [
            {
              ...IMPLEMENTED,
              files: {
                "value.ts":
                  mode === "returns"
                    ? limitSource.replace("10", "11")
                    : limitSource,
              },
            },
          ],
        },
        true,
      );
      const result = start();
      if (mode === "runs") assertSucceeded(result);
      else {
        const problem = assertStopped(result, "verification-technical");
        assert.match(
          String(problem.detail),
          mode === "returns"
            ? /Missing replacement.*empty/s
            : /Unexplained exit/,
        );
        assertNoReview(roles());
      }
    },
  );
}

for (const mode of [
  "failing",
  "passing",
  "only suite",
  "missing evidence",
  "skip",
  "unrelated",
  "fixture",
  "one explained",
  "multiple",
  "lost",
]) {
  test("partial correction on the base: " + mode, () => {
    const guard = mode === "lost" ? "if (!process.env.HIDE) " : "";
    const addition =
      mode === "only suite"
        ? ""
        : guard +
          'test("eleven",()=>expect(value.allowed(' +
          (mode === "passing" || mode === "lost" ? 8 : 10) +
          ")).toBe(true));\n";
    const suite =
      mode === "unrelated"
        ? 'describe("setup",()=>{if (!value.limit) throw Error("broken fixture");});' +
          limitSuite
        : mode === "multiple"
          ? limitSuite +
            'describe("lower",()=>{const floor=value.floor();test("floor",()=>expect(floor).toBe(0));});'
          : mode === "fixture" || mode === "one explained"
            ? 'describe("setup",()=>{if (!value.limit) console.log(({} as any).config.key);});' +
              limitSuite
            : mode === "skip"
              ? limitSuite.replace("test(", "test.skip(")
              : limitSuite;
    const { start, resume, worktree, roles, f } = setup(
      {
        verify: [
          { files: { [limitPath]: ordinaryLimit }, reply: verified },
          {
            files: { [limitPath]: ordinaryLimit + addition + suite },
            reply: draft("v2", "limit"),
          },
        ],
        compare: [
          limitCoverage,
          {
            reply: {
              session_id: "c2",
              result: JSON.stringify({
                reason: "base lacks limit",
                outsideEvidence:
                  mode === "fixture"
                    ? undefined
                    : mode === "one explained"
                      ? limitEvidence(limitPath).map((row) => ({
                          ...row,
                          id: row.id.replace(".1", ".2"),
                        }))
                      : mode === "multiple"
                        ? [
                            ...limitEvidence(limitPath),
                            ...limitEvidence(limitPath).map((row) => ({
                              ...row,
                              id: row.id.replace(".1", ".2"),
                              clause: "floor returns zero",
                              site: "value.floor() in lower",
                            })),
                          ]
                        : limitEvidence(limitPath),
                assessments: assessments(),
                findings: [],
                expectedFailure: "boundary fails",
                expectedFailures:
                  mode === "missing evidence"
                    ? {}
                    : {
                        [limitPath]: "value.ts lacks the agreed limit function",
                      },
              }),
            },
          },
        ],
        implement: [
          {
            ...IMPLEMENTED,
            files: {
              "value.ts":
                "export const allowed=(n:number)=>n<=10; export const limit=()=>10;" +
                (mode === "multiple" ? "export const floor=()=>0;" : ""),
            },
          },
        ],
      },
      true,
      "Allow ten and add a limit function returning 10 to value.ts." +
        (mode === "multiple" ? " Add floor() returning zero." : ""),
    );
    assertStopped(start(), "verification-technical");
    if (mode === "lost") {
      stubBun(f, "export HIDE=1");
    }
    const result = resume();
    const rejection: Record<string, RegExp> = {
      unrelated: /broken fixture/,
      fixture: /Unexplained outside error/,
      "one explained":
        /Unexplained outside error: limit.test.ts#1.1, limit.test.ts#2.1/,
      lost: /Missing, duplicate or unexecuted original cases/,
      skip: /Unexecuted addition/,
      "missing evidence": /recheck is exhausted/,
    };
    if (rejection[mode]) {
      const stop = assertStopped(result, "verification-technical");
      assert.match(String(stop.detail), rejection[mode]);
      if (mode === "one explained") {
        const { execution } = JSON.parse(String(stop.detail));
        assert.match(
          execution.discarded[0].outsideErrors[0].trace,
          /config.key/,
        );
        assert.match(execution.files[0].outsideErrors[1].trace, /limit/);
        assertStopped(resume(), "verification-technical");
        assert.equal(roles().filter((role) => role === "compare").length, 2);
      }
      assertNoReview(roles());
      return;
    }
    assertSucceeded(result);
    const record = launchRecord(worktree);
    const { execution } = (
      record.verification as {
        history: {
          execution: {
            files: { verified: boolean; cases: { name: string }[] }[];
          };
        };
      }
    ).history;
    assert.equal(execution.files[0].verified, false);
    const names = addition ? ["eleven", "ordinary"] : ["ordinary"];
    assert.deepEqual(execution.files[0].cases.map((c) => c.name).sort(), names);
    const integration = record.integration as {
      files: { path: string; cases: { name: string }[] }[];
    };
    assert.deepEqual(
      integration.files
        .find((f) => f.path === limitPath)
        ?.cases.map((c) => c.name)
        .sort(),
      [...names, "limit", ...(mode === "multiple" ? ["floor"] : [])].sort(),
    );
    assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  });
}
