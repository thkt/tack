import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { judged } from "./_judgment.ts";
import {
  IMPLEMENTED,
  ISSUE_REPLY,
  assertStopped,
  assertSucceeded,
  launchRecord,
  sampleTest,
  useLaunchFixture,
  writeCommand,
} from "./_launch-fixture.ts";
import {
  assessments,
  boundary,
  comparison,
  draft,
  finding,
  limitSource,
  verified,
} from "./_verification.ts";

useLaunchFixture();

test("joined execution cannot overwrite an implementation replaced during the run", async () => {
  const { start, f, worktree, read } = judged(
    {
      verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
    },
    true,
  );
  const bun = join(f.bin, "bun");
  writeCommand(
    bun,
    readFileSync(bun, "utf8").replace(
      "exec ",
      'if [ "$2" = ./limit.test.ts ]; then echo replacement > "' +
        join(worktree, "value.ts") +
        '"; fi\nexec ',
    ),
  );
  assertStopped(await start(), "verification-technical");
  assert.equal(read("value.ts"), "replacement\n");
  assert.equal(existsSync(join(worktree, "limit.test.ts")), false);
});

test("original branch cannot disappear from a resolution accepted by the mapper", async () => {
  const { start } = judged({
    implement: [
      { ...IMPLEMENTED, files: { "result.test.ts": sampleTest("branch") } },
    ],
    resolve: [{ files: { "result.test.ts": sampleTest("verify 0") } }],
  });
  assertStopped(await start(), "verification-technical");
});

for (const mode of ["skip", "missing", "duplicate", "unchanged"]) {
  test(
    "original existing case in another file with the same name: " + mode,
    async () => {
      const { start } = judged(
        {
          implement: [
            {
              ...IMPLEMENTED,
              files: { "helper.ts": 'export const mode = "' + mode + '";' },
            },
          ],
        },
        false,
        ISSUE_REPLY.body,
        {
          "helper.ts": 'export const mode = "base";',
          "existing & other_test.ts": `import {test} from "bun:test"; import {mode} from "./helper";
        test("always",()=>{});
        if(mode!=="missing") (mode==="skip"?test.skip:test)("verify 0",()=>{});
        if(mode==="duplicate") test("verify 0",()=>{});`,
        },
      );
      if (mode === "unchanged") assertSucceeded(await start());
      else {
        assertStopped(await start(), "verification-technical");
      }
    },
  );
}

for (const disabled of [true, false]) {
  test(
    "mapper must assess helper behavior from both original runs, disabled=" +
      disabled,
    async () => {
      const { start, mappings } = judged(
        {
          verify: [
            {
              files: {
                "limit.test.ts":
                  'import {test,expect} from "bun:test";import {check} from "./helper";import {limit} from "./value";test("limit",()=>{expect(typeof limit).toBe("number");check(limit);});',
              },
              reply: verified,
            },
          ],
          implement: [
            {
              ...IMPLEMENTED,
              files: disabled
                ? { "helper.ts": "export const check = () => {};" }
                : { "value.ts": "export const limit = 10;" },
            },
          ],
        },
        false,
        "limit must be 10",
        {
          "helper.ts":
            'import {expect} from "bun:test";export const check = n => expect(n).toBe(10);',
          "value.ts": "export const limit = 9;",
        },
      );
      if (disabled) {
        assertStopped(await start(), "verification-conflict");
      } else assertSucceeded(await start());
      const { runs, implementation } = mappings.at(-1)!;
      assert.equal(runs.independent[0].cases[0].failed, true);
      assert.equal(runs.joined[0].cases[0].failed, false);
      assert.match(implementation, disabled ? /helper.ts/ : /value.ts/);
    },
  );
}

test("JUnit file, suite and escaped case name distinguish otherwise identical observations", async () => {
  const { start, worktree } = judged({}, false, ISSUE_REPLY.body, {
    "existing & other_test.ts":
      'import {describe,test} from "bun:test";for(const suite of ["left","right"])describe(suite,()=>test("a & b\\nline",()=>{}));',
  });
  assertSucceeded(await start());
  const record = launchRecord(worktree).integration as {
    files: { path: string; cases: { suite: string; name: string }[] }[];
  };
  const cases = record.files.find(
    (f) => f.path === "existing & other_test.ts",
  )!.cases;
  assert.deepEqual(
    cases.map((c) => [c.suite, c.name]),
    [
      ["left", "a & b\nline"],
      ["right", "a & b\nline"],
    ],
  );
});

for (const mode of [
  "module",
  "superclass",
  "typo",
  "dependency",
  "unexplained",
  "reused",
  "still missing",
]) {
  test("zero cases before integration: " + mode, async () => {
    const path = "limit.test.ts";
    const superclass = mode === "superclass";
    const specifier =
      mode === "typo"
        ? "./limti"
        : mode === "dependency"
          ? "missing-package"
          : "./limit";
    const source = superclass
      ? 'import {test,expect} from "bun:test"; import * as v from "./value"; class X extends v.Limit {} test("limit",()=>expect(new X().max).toBe(10));'
      : boundary.replace("./value", specifier);
    const clause = superclass
      ? "Add Limit with max 10 to value.ts"
      : "Create limit.ts exporting limit equal to 10";
    const invalid = mode === "typo" || mode === "dependency";
    const evidence = [1, 2].map((attempt) => ({
      id: path + "#" + (mode === "reused" ? 1 : attempt) + ".1",
      clause,
      baseApi: superclass
        ? "value.ts only exports allowed"
        : "limit.ts is absent on base",
      site: superclass
        ? "class X extends v.Limit requires the missing constructor"
        : "import {limit} from ./limit cannot resolve the required new file",
    }));
    const { start, resume, worktree } = judged(
      {
        verify: [
          { files: { [path]: "wrong" }, reply: verified },
          {
            files: { [path]: source },
            reply: {
              session_id: "v2",
              result: JSON.stringify({
                expected: "limit is ten",
                findings: [],
              }),
            },
          },
        ],
        compare: [
          comparison("c", finding("test", "limit", [path])),
          {
            reply: {
              session_id: "c2",
              result: JSON.stringify({
                reason: invalid ? "wrong import" : clause,
                assessments: assessments(),
                findings: invalid
                  ? [
                      finding("technical", "unexpected import " + specifier, [
                        path,
                      ]),
                    ]
                  : [],
                outsideEvidence: invalid
                  ? []
                  : mode === "unexplained"
                    ? evidence.slice(1)
                    : evidence,
              }),
            },
          },
        ],
        implement: [
          {
            ...IMPLEMENTED,
            files: superclass
              ? { "value.ts": limitSource + "export class Limit { max = 10 }" }
              : {
                  [mode === "still missing" ? "other.ts" : "limit.ts"]:
                    "export const limit = 10;",
                },
          },
        ],
      },
      true,
      clause,
    );
    const first = assertStopped(await start(), "verification-technical");
    assert.match(
      String(first.detail),
      superclass
        ? /superclass is not a constructor/
        : /Cannot find (module|package)/,
    );
    const result = await resume();
    if (superclass || mode === "module") {
      assertSucceeded(result);
      const { files } = launchRecord(worktree).integration as {
        files: {
          path: string;
          cases: { name: string; assertions: string }[];
        }[];
      };
      const cases = files.find((file) => file.path === path)?.cases;
      assert.deepEqual(
        cases?.map((item) => [item.name, item.assertions]),
        [["limit", "1"]],
      );
      return;
    }
    const stopped = assertStopped(result, "verification-technical");
    assert.match(
      String(stopped.detail),
      invalid
        ? /unexpected import/
        : mode === "reused"
          ? /duplicate outside error/
          : mode === "unexplained"
            ? /Unexplained outside error: limit.test.ts#1.1/
            : /Missing, duplicate or unexecuted/,
    );
  });
}

test("zero cases without an outside error cannot defer a nonzero exit to integration", async () => {
  const path = "limit.test.ts";
  const source = `import {test, expect} from "bun:test";
import * as v from "./value";
if (!v.limit) process.exit(3);
test("limit", () => expect(v.limit).toBe(10));`;
  const { start, resume } = judged(
    {
      verify: [
        { files: { [path]: "wrong" }, reply: verified },
        { files: { [path]: source }, reply: draft("v2", "limit is ten") },
      ],
      compare: [
        comparison("c", finding("test", "limit", [path])),
        {
          reply: {
            session_id: "c2",
            result: JSON.stringify({
              reason: "base lacks limit",
              assessments: assessments(),
              findings: [],
              outsideEvidence: [],
            }),
          },
        },
      ],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
    },
    true,
    "Add a named export limit to value.ts with numeric value 10.",
  );
  assertStopped(await start(), "verification-technical");
  const stop = assertStopped(await resume(), "verification-technical");
  const { execution } = JSON.parse(String(stop.detail));
  assert.equal(execution.discarded.length, 1);
  assert.equal(execution.files.length, 1);
  for (const attempt of [execution.discarded[0], execution.files[0]]) {
    assert.equal(attempt.code, 3);
    assert.deepEqual(attempt.cases, []);
    assert.deepEqual(attempt.outsideErrors, []);
  }
  assert.match(String(stop.detail), /recheck is exhausted/);
});
