import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { compareCases } from "../../../scripts/verification/integration.ts";
import { junitReport } from "../../../scripts/proof.ts";
import {
  replayFixture,
  roundWorker,
  run,
  worktreeOf,
  roundCalls,
  checkedPackage,
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeRounds,
  git,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  useLaunchFixture,
  assertNoReview,
} from "../../fixtures/_launch-fixture.ts";
import {
  draft,
  limitPath,
  assessments,
  verified,
  finding,
  comparison,
} from "../_replies.ts";
import {
  stubBun,
  limitRecheck,
  setup,
  boundary,
  limitSource,
} from "../_verification.ts";

useLaunchFixture();

const stoppedLimit = (load: boolean) =>
  replayFixture(() => {
    const path = "limit.test.ts";
    const testSource =
      boundary.replace(
        'test("limit"',
        'const check = globalThis.process.env.HIDE ? test.skip : test; check("limit"',
      ) + 'if (process.env.DUPLICATE) test("limit",()=>{});';
    const { start, f } = setup(
      {
        verify: [
          { files: { [path]: "wrong" }, reply: verified },
          {
            reply: {
              session_id: "v2",
              result: JSON.stringify({
                expected: "limit is ten",
                findings: [],
                changes: { [path]: { replace: [testSource] } },
                correctedCases: { [path]: ["limit"] },
              }),
            },
          },
        ],
        compare: [
          comparison("c", finding("test", "limit", [path])),
          limitRecheck(
            path,
            "new API",
            "value.ts lacks the agreed limit export",
          ),
        ],
        implement: [
          {
            ...IMPLEMENTED,
            files: {
              "value.ts": load
                ? "export const allowed = () => true;"
                : limitSource,
              "package.json": checkedPackage(
                "bun test ./implementation.test.ts",
              )["package.json"],
            },
          },
        ],
      },
      true,
      "## 範囲\n\n- Add a named export limit to value.ts with numeric value 10.",
    );
    assertStopped(start(), "verification-technical");
    return f;
  });
const limitReady = stoppedLimit(false);
const limitUnloaded = stoppedLimit(true);
for (const mode of ["pass", "skip", "missing", "load", "duplicate"]) {
  test(
    "joined copy requires the formerly unloaded limit case once: " + mode,
    () => {
      const f = mode === "load" ? limitUnloaded() : limitReady();
      const worktree = worktreeOf(f);
      const roles = () => roundCalls(f).map((c) => c.role);

      if (mode !== "pass" && mode !== "load") {
        const action =
          mode === "skip"
            ? "export HIDE=1"
            : mode === "missing"
              ? 'shift 2; set -- test ./implementation.test.ts "$@"'
              : "export DUPLICATE=1";
        stubBun(
          f,
          'if [ -f .git/implementation.patch ] && [ "$2" = ./limit.test.ts ]; then ' +
            action +
            "; fi",
        );
      }
      const result = run(f, ["resume", worktree]);
      if (mode === "pass") {
        assertSucceeded(result);
        const record = launchRecord(worktree);
        const input = JSON.parse(
          readFileSync(join(f.logs, "mapping-input"), "utf8"),
        );
        const original = JSON.parse(
          readFileSync(input.correctionRecord, "utf8"),
        );
        assert.equal(input.execution, undefined);
        assert.equal(original.execution.files[0].path, "limit.test.ts");
        assert.deepEqual(input.runs.correctedFromJoined, ["limit.test.ts"]);
        assert.ok(
          input.runs.joined.some(
            (run: { path: string }) => run.path === "limit.test.ts",
          ),
        );
        assert.equal(
          (record.integration as { tree: string }).tree,
          git(worktree, "rev-parse", "HEAD^{tree}"),
        );
        assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
      } else {
        const { detail } = assertStopped(result, "verification-technical");
        const issue = JSON.parse(
          String(detail).split(
            "Missing, duplicate or unexecuted original cases: ",
          )[1],
        ).issue;
        if (mode === "skip")
          assert.match(issue, /^Unexecuted addition: .*limit\.test\.ts/);
        else if (mode === "duplicate")
          assert.equal(
            issue,
            'corrected to joined: ["limit.test.ts","","limit"]',
          );
        else assert.equal(issue, "Invalid joined result: limit.test.ts");
        assertNoReview(roles());
      }
    },
  );
}

test("resume resolves competing edits in a copy and preserves both inputs exactly once", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0", () => {});\n';
  const { start, resume, f, roles, worktree, read } = setup({
    implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
  });
  const failure = assertStopped(start(), "test-conflict");
  const archive = join(String(failure.detail).split(": ")[0], ".git");
  assert.match(
    readFileSync(join(archive, "implementation.patch"), "utf8"),
    /branch/,
  );
  assert.match(
    readFileSync(join(archive, "independent.patch"), "utf8"),
    /verify 0/,
  );
  assert.equal(read(path), original);
  fakeRounds(f, { resolve: [{ files: { [path]: merged } }], ...CLEAN_REVIEWS });
  assertSucceeded(resume());
  assert.equal(read(path), merged);
  const mapping = JSON.parse(
    readFileSync(join(f.logs, "mapping-input"), "utf8"),
  );
  assert.equal(mapping.resolutionFrom, undefined);
  assert.match(mapping.resolution, /verify 0/);
  assert.notEqual(mapping.resolution, mapping.patch.trimEnd());
  const record = launchRecord(worktree).integration as {
    files: { cases: { name: string }[] }[];
  };
  assert.deepEqual(record.files[0].cases.map((c) => c.name).sort(), [
    "branch",
    "verify 0",
  ]);
  assert.equal(roles().filter((r) => r === "implement").length, 1);
});

test("shared setup can disable implementation checks while the project command succeeds", () => {
  const { start, roles, worktree } = setup(
    {
      verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
      implement: [
        {
          ...IMPLEMENTED,
          files: {
            "value.ts": limitSource,
            "setup.ts":
              'import {test} from "bun:test"; export const check = test.skip;',
            "branch.test.ts":
              'import { check } from "./setup"; check("branch",()=>{});',
          },
        },
      ],
    },
    true,
  );
  assertStopped(start(), "verification-technical");
  assert.equal(
    spawnSync(process.execPath, ["test"], { cwd: worktree }).status,
    0,
  );
  assertNoReview(roles());
});

test("joined execution cannot overwrite an implementation replaced during the run", () => {
  const { start, f, worktree, read, roles } = setup(
    {
      verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
    },
    true,
  );

  stubBun(
    f,
    'if [ "$2" = ./limit.test.ts ]; then echo replacement > "' +
      join(worktree, "value.ts") +
      '"; fi',
  );
  assertStopped(start(), "verification-technical");
  assert.equal(read("value.ts"), "replacement\n");
  assert.equal(existsSync(join(worktree, "limit.test.ts")), false);
  assertNoReview(roles());
});

test("a joined assertion returns to implementation even without a project check command", () => {
  const { start, roles, worktree, read } = setup({
    verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
    implement: [
      { ...IMPLEMENTED, files: { "value.ts": "export const limit = 9;" } },
    ],
    continue: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
  });
  assertSucceeded(start());
  assert.equal(read("limit.test.ts"), boundary);
  const calls = roles().slice(0, 4);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assert.equal(calls.at(-1), "continue");
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "compare", "continue"],
  );
  assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  assert.equal(launchRecord(worktree).checks, undefined);
});

test("original branch cannot disappear from a resolution accepted by the mapper", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0", () => {});';
  const { start, roles, read, f, resume } = setup({
    implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
    resolve: [{ files: { [path]: sampleTest("verify 0") } }],
  });
  const failure = assertStopped(start(), "verification-technical");
  assert.match(
    String(failure.detail),
    /Missing, duplicate or unexecuted original cases: .*branch/,
  );
  assertNoReview(roles());
  assert.equal(read(path), original);
  fakeRounds(f, { resolve: [{ files: { [path]: merged } }], ...CLEAN_REVIEWS });
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

for (const mode of ["skip", "joined duplicate", "duplicate"]) {
  test(
    "original existing case in another file with the same name: " + mode,
    () => {
      const path = "existing & other_test.ts";
      const xml =
        '<testcase file="existing &amp; other_test.ts" name="verify 0"';
      const run = (body: string) => ({
        path,
        code: 0,
        output: "",
        cases: junitReport(`<testsuite>${body}</testsuite>`, path).cases,
      });
      const one = run(xml + "/>");
      const two = run((xml + "/>").repeat(2));
      const originals = {
        independent: [one],
        implementation: [mode === "duplicate" ? two : one],
      };
      const joined =
        mode === "skip" ? run(xml + "><skipped/></testcase>") : two;
      assert.deepEqual(
        joined.cases.map((item) => item.skipped),
        mode === "skip" ? [true] : [false, false],
      );
      const other = { ...one, path: "result.test.ts" };
      assert.deepEqual(
        compareCases([other, one], {
          independent: [one],
          implementation: [one],
        }),
        [],
      );
      assert.equal(
        compareCases([other, joined], originals),
        'independent to joined: ["existing & other_test.ts","","verify 0"]',
      );
    },
  );
}

for (const mode of ["missing", "branch duplicate", "unchanged"]) {
  test(
    "original existing case in another file with the same name: " + mode,
    () => {
      const { start, roles } = setup(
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
        if(mode!=="missing") test("verify 0",()=>{});
        import {existsSync} from "node:fs";
        const merged = existsSync(new URL("./result.test.ts", import.meta.url));
        if(!merged && mode==="branch duplicate") test("verify 0",()=>{});`,
        },
      );
      if (mode === "unchanged") assertSucceeded(start());
      else {
        const stop = assertStopped(start(), "verification-technical");
        const source =
          mode === "branch duplicate" ? "implementation" : "independent";
        assert.ok(
          String(stop.detail).includes(source + " to joined:"),
          String(stop.detail),
        );
        assert.match(
          String(stop.detail),
          /existing & other_test\.ts.*verify 0/,
        );
        assertNoReview(roles());
      }
    },
  );
}

for (const disabled of [true, false]) {
  test(
    "joined review receives helper evidence and respects the mapper verdict, disabled=" +
      disabled,
    () => {
      const { start, roles, f } = setup(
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
        roundWorker(f, { effective: false });
        assertStopped(start(), "verification-conflict");
        assertNoReview(roles());
      } else assertSucceeded(start());
      const data = JSON.parse(
        readFileSync(join(f.logs, "mapping-input"), "utf8"),
      );
      assert.equal(data.runs.independent[0].cases[0].failed, true);
      assert.equal(data.runs.joined[0].cases[0].failed, false);
      assert.match(data.implementation, disabled ? /helper.ts/ : /value.ts/);
      assert.deepEqual(
        data.runs.reductions,
        disabled
          ? [
              {
                id: 0,
                source: "independent",
                suite: "",
                path: "limit.test.ts",
                name: "limit",
                kind: "expect",
                before: 2,
                after: 1,
              },
            ]
          : [],
      );
    },
  );
}

const missingImport = (
  specifier: string,
  variant?: "superclass" | "missing",
) => {
  const superclass = variant === "superclass";
  const source = superclass
    ? 'import {test,expect} from "bun:test"; import * as v from "./value"; class X extends v.Limit {} test("limit",()=>expect(new X().max).toBe(10));'
    : boundary.replace("./value", specifier);
  const clause = superclass
    ? "Add Limit with max 10 to value.ts"
    : "Create limit.ts exporting limit equal to 10";
  const script = {
    ...CLEAN_REVIEWS,
    verify: [
      { files: { [limitPath]: "wrong" }, reply: verified },
      {
        reply: draft("v2", "limit is ten", [], {
          [limitPath]: { replace: [source] },
        }),
      },
    ],
    compare: [comparison("c", finding("test", "limit", [limitPath]))],
    implement: [
      {
        ...IMPLEMENTED,
        files: superclass
          ? { "value.ts": limitSource + "export class Limit { max = 10 }" }
          : {
              [variant === "missing" ? "other.ts" : "limit.ts"]:
                "export const limit = 10;",
            },
      },
    ],
  };
  const { start, resume, worktree, roles, f } = setup(script, true, clause);
  const first = assertStopped(start(), "verification-technical");
  assert.match(
    String(first.detail),
    superclass
      ? /superclass is not a constructor/
      : /Cannot find (module|package)/,
  );
  return {
    ...f,
    resume,
    worktree,
    roles,
    script,
    clause,
    superclass,
    specifier,
  };
};
const moduleStopped = replayFixture(() => missingImport("./limit"));
for (const [mode, arrange] of [
  ["module", moduleStopped],
  ["superclass", () => missingImport("./value", "superclass")],
  ["typo", () => missingImport("./limti")],
  ["dependency", () => missingImport("missing-package")],
  ["unexplained", moduleStopped],
  ["reused", moduleStopped],
  ["still missing", () => missingImport("./limit", "missing")],
] as const) {
  test("zero cases before integration: " + mode, () => {
    const f = arrange();
    const { resume, worktree, roles, script, clause, superclass, specifier } =
      f;
    const path = limitPath;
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
    const reply = {
      session_id: "c2",
      result: JSON.stringify({
        reason: invalid ? "wrong import" : clause,
        assessments: assessments(),
        findings: invalid
          ? [finding("technical", "unexpected import " + specifier, [path])]
          : [],
        outsideEvidence: invalid
          ? []
          : mode === "unexplained"
            ? evidence.slice(1)
            : evidence,
      }),
    };
    fakeRounds(f, { ...script, compare: [...script.compare, { reply }] });
    const result = resume();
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
    assertNoReview(roles());
  });
}

test("zero cases without an outside error cannot defer a nonzero exit to integration", () => {
  const path = "limit.test.ts";
  const source = `import {test, expect} from "bun:test";
import * as v from "./value";
if (!v.limit) process.exit(3);
test("limit", () => expect(v.limit).toBe(10));`;
  const { start, resume, roles } = setup(
    {
      verify: [
        { files: { [path]: "wrong" }, reply: verified },
        {
          reply: draft("v2", "limit is ten", [], {
            [path]: { replace: [source] },
          }),
        },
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
  assertStopped(start(), "verification-technical");
  const stop = assertStopped(resume(), "verification-technical");
  const { execution } = JSON.parse(String(stop.detail));
  assert.equal(execution.discarded.length, 1);
  assert.equal(execution.files.length, 1);
  for (const attempt of [execution.discarded[0], execution.files[0]]) {
    assert.equal(attempt.code, 3);
    assert.deepEqual(attempt.cases, []);
    assert.deepEqual(attempt.outsideErrors, []);
  }
  assert.match(String(stop.detail), /recheck is exhausted/);
  assertNoReview(roles());
});

test("two slots overlap the baselines, lend a slot to implementation and keep joined reports separate", () => {
  const file = (id: string) => `
 import {test, expect} from "bun:test";
 import {existsSync,writeFileSync} from "node:fs";
 const variant=existsSync(".git/implementation.patch")?"joined":existsSync("CHANGE.md")?"implementation":"independent";
 const path=process.env.LOGS+"/waiting-";
 const partner=variant==="joined"?"joined-${id === "a" ? "b" : "a"}":
   variant==="independent"?"implementation-a":"${id === "b" ? "implementation-c" : "independent-a"}";
 test("${id}",()=>{
 writeFileSync(path+variant+"-${id}","ready");
 const stop=Date.now()+3000;
 while(!existsSync(path+partner)&&Date.now()<stop) Bun.sleepSync(10);
 expect(existsSync(path+partner)).toBe(true);
 });
 `;
  const { start, f } = setup(
    { implement: [{ ...IMPLEMENTED, files: { "c.test.ts": file("c") } }] },
    false,
    undefined,
    {
      "a.test.ts": file("a"),
      "b.test.ts": file("b"),
    },
  );
  assertSucceeded(start({ LAUNCH_TEST_JOBS: "2" }));
  const { references } = JSON.parse(
    readFileSync(join(f.logs, "mapping-input"), "utf8"),
  );
  for (const key of ["independent", "implementation", "joined"]) {
    const runs = JSON.parse(readFileSync(references[key].file, "utf8"));
    assert.deepEqual(
      runs
        .slice(0, 2)
        .map((r: { path: string; code: number; cases: { name: string }[] }) => [
          r.path,
          r.code,
          r.cases[0].name,
        ]),
      [
        ["a.test.ts", 0, "a"],
        ["b.test.ts", 0, "b"],
      ],
    );
  }
});
