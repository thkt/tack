/// <reference types="node" />
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  replayFixture,
  run,
  worktreeOf,
  roundCalls,
  checkedPackage,
  REJECTED,
  REPAIRED,
  judging,
  allStates,
  type Turn,
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeRounds,
  git,
  IMPLEMENTED,
  interceptGit,
  ISSUE_REPLY,
  launchRecord,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import {
  draft,
  assessments,
  verified,
  finding,
  comparison,
} from "./_verification-replies.ts";
import {
  limitEvidence,
  setup,
  boundary,
  limitSource,
} from "./_verification.ts";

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
            files: { [path]: testSource },
            reply: {
              session_id: "v2",
              result: JSON.stringify({
                expected: "limit is ten",
                findings: [],
                correctedCases: { [path]: ["limit"] },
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
      const bun = join(f.bin, "bun");
      if (mode !== "pass" && mode !== "load") {
        const action =
          mode === "skip"
            ? "export HIDE=1"
            : mode === "missing"
              ? 'shift 2; set -- test ./implementation.test.ts "$@"'
              : "export DUPLICATE=1";
        writeFileSync(
          bun,
          readFileSync(bun, "utf8").replace(
            "exec ",
            'if [ -f .git/implementation.patch ] && [ "$2" = ./limit.test.ts ]; then ' +
              action +
              "; fi\nexec ",
          ),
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
        assert.ok(
          !roles().includes("self") && !roles().includes("independent"),
        );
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
  assert.ok(!roles().includes("self") && !roles().includes("independent"));
});

test("joined execution cannot overwrite an implementation replaced during the run", () => {
  const { start, f, worktree, read, roles } = setup(
    {
      verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
    },
    true,
  );
  const bun = join(f.bin, "bun");
  writeFileSync(
    bun,
    readFileSync(bun, "utf8").replace(
      "exec ",
      'if [ "$2" = ./limit.test.ts ]; then echo replacement > "' +
        join(worktree, "value.ts") +
        '"; fi\nexec ',
    ),
  );
  assertStopped(start(), "verification-technical");
  assert.equal(read("value.ts"), "replacement\n");
  assert.equal(existsSync(join(worktree, "limit.test.ts")), false);
  assert.ok(!roles().includes("self") && !roles().includes("independent"));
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
  const { start, roles } = setup({
    implement: [
      { ...IMPLEMENTED, files: { "result.test.ts": sampleTest("branch") } },
    ],
    resolve: [{ files: { "result.test.ts": sampleTest("verify 0") } }],
  });
  assertStopped(start(), "verification-technical");
  assert.ok(!roles().includes("self"));
});

for (const mode of ["skip", "missing", "duplicate", "unchanged"]) {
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
        if(mode!=="missing") (mode==="skip"?test.skip:test)("verify 0",()=>{});
        if(mode==="duplicate") test("verify 0",()=>{});`,
        },
      );
      if (mode === "unchanged") assertSucceeded(start());
      else {
        assertStopped(start(), "verification-technical");
        assert.ok(!roles().includes("independent"));
      }
    },
  );
}

for (const disabled of [true, false]) {
  test(
    "mapper must assess helper behavior from both original runs, disabled=" +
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
        assertStopped(start(), "verification-conflict");
        assert.ok(!roles().includes("self"));
      } else assertSucceeded(start());
      const data = JSON.parse(
        readFileSync(join(f.logs, "mapping-input"), "utf8"),
      );
      assert.equal(data.runs.independent[0].cases[0].failed, true);
      assert.equal(data.runs.joined[0].cases[0].failed, false);
      assert.match(data.implementation, disabled ? /helper.ts/ : /value.ts/);
    },
  );
}

const observedFiles = {
  "observe.test.ts":
    sampleTest("observe") +
    `
      import { appendFileSync, existsSync } from "node:fs";
      const side=existsSync(".git/implementation.patch")?"joined":existsSync("CHANGE.md")?"implementation":"independent";
      appendFileSync(process.env.LOGS + "/observations", side+"\\n");
    `,
};
const interruptedMapping = replayFixture(() => {
  const { f, start } = setup({}, false, ISSUE_REPLY.body, observedFiles);
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  assertStopped(start(), "verification-failed");

  return f;
});

for (const mode of ["unchanged", "damaged", "environment"]) {
  test(
    "mapping resume reuses only intact baselines and runs joined tests: " +
      mode,
    () => {
      const f = interruptedMapping();
      const { references } = JSON.parse(
        readFileSync(join(f.logs, "mapping-input"), "utf8"),
      );
      const observations = () =>
        readFileSync(join(f.logs, "observations"), "utf8").trim().split("\n");
      assert.deepEqual(observations().sort(), [
        "implementation",
        "independent",
        "joined",
      ]);
      if (mode === "damaged") {
        const path = references.implementation.file;
        const runs = JSON.parse(readFileSync(path, "utf8"));
        runs[0].output = "altered";
        writeFileSync(path, JSON.stringify(runs, null, 2) + "\n");
      }
      assertSucceeded(
        run(
          f,
          ["resume", worktreeOf(f)],
          mode === "environment" ? { CHANGED_TEST_INPUT: "yes" } : {},
        ),
      );
      assert.deepEqual(
        observations().slice(3).sort(),
        mode === "unchanged"
          ? ["joined"]
          : mode === "damaged"
            ? ["implementation", "joined"]
            : ["implementation", "independent", "joined"],
      );
      const current = JSON.parse(
        readFileSync(join(f.logs, "mapping-input"), "utf8"),
      ).references;
      for (const side of ["independent", "implementation", "joined"]) {
        assert.notEqual(current[side].file, references[side].file);
        assert.equal(
          JSON.parse(readFileSync(current[side].file, "utf8")).some(
            (file: { path: string }) => file.path === "observe.test.ts",
          ),
          true,
        );
      }
    },
  );
}

test("continue resumes integration without repeating work or resolving the same conflict", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const independent = boundary;
  const { start, resume, f, roles, worktree } = setup({
    verify: [{ files: { [path]: independent }, reply: verified }],
    implement: [
      {
        ...IMPLEMENTED,
        files: { [path]: original, "value.ts": "export const limit = 9;" },
      },
    ],
    resolve: [{ files: { [path]: independent + '\ntest("branch",()=>{});' } }],
    continue: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
  });
  writeFileSync(join(f.logs, "interrupt-mapping"), "continue");
  assertStopped(start(), "verification-failed");
  assert.ok(launchRecord(worktree).pending_turn);
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(roles().filter((r) => r === "continue").length, 1);
  assert.equal(launchRecord(worktree).pending_turn, undefined);
});

test("repair resumes its pending integration before the next review", () => {
  const { start, resume, f, roles, worktree } = setup(
    {
      implement: [
        { ...IMPLEMENTED, files: { "result.test.ts": sampleTest("verify 0") } },
      ],
      self: [
        REJECTED.self as Turn,
        { reply: judging("self-2", allStates("fixed")) },
      ],
      independent: [
        REJECTED.independent as Turn,
        { reply: judging("ind-2", allStates("fixed")) },
      ],
      repair: [REPAIRED],
    },
    false,
    ISSUE_REPLY.body,
    observedFiles,
  );

  writeFileSync(join(f.logs, "interrupt-mapping"), "repair");
  assertStopped(start(), "verification-failed");
  assert.ok(launchRecord(worktree).pending_turn);
  const runs = () =>
    readFileSync(join(f.logs, "observations"), "utf8").trim().split("\n");
  assert.deepEqual(runs().sort(), [
    "implementation",
    "implementation",
    "independent",
    "joined",
    "joined",
  ]);
  assertSucceeded(resume());
  assert.deepEqual(runs().slice(5), ["joined"]);
  assert.equal(roles().filter((r) => r === "repair").length, 1);
  assert.equal((launchRecord(worktree).repairs as unknown[]).length, 1);
  assert.equal(launchRecord(worktree).pending_turn, undefined);
});

test("a resolved copy survives interruption before mapping without requesting another solution", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0",()=>{});';
  const { start, resume, f, read } = setup({
    implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
    resolve: [{ files: { [path]: merged } }],
  });
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  assertStopped(start(), "verification-failed");
  assert.equal(read(path), original);
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

test("removing the required project command during repair cannot turn a join into check evidence", () => {
  const { start, roles, worktree } = setup(
    {
      verify: [{ acceptance: true, reply: verified }],
      continue: [
        {
          ...IMPLEMENTED,
          files: { "value.ts": limitSource, "package.json": "{}" },
        },
      ],
    },
    true,
  );
  assertStopped(start(), "check-unverified");
  assert.equal(launchRecord(worktree).checks, undefined);
  assert.ok(!roles().includes("independent"));
});

test("a replaced commit gets a standalone integration without rerunning implementation", () => {
  const { start, resume, worktree, roles } = setup({
    self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
    independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
  });
  assertSucceeded(start());
  const previous = launchRecord(worktree).integration;
  writeFileSync(join(worktree, "CHANGE.md"), "replacement\n");
  git(worktree, "commit", "--amend", "-am", "replacement");
  const result = assertSucceeded(resume());
  assert.equal((result.steps as { action: string }[])[0].action, "integrate");
  assert.notDeepEqual(launchRecord(worktree).integration, previous);
  assert.equal(roles().filter((r) => r === "implement").length, 1);
});

test("JUnit file, suite and escaped case name distinguish otherwise identical observations", () => {
  const { start, worktree } = setup({}, false, ISSUE_REPLY.body, {
    "existing & other_test.ts":
      'import {describe,test} from "bun:test";for(const suite of ["left","right"])describe(suite,()=>test("a & b\\nline",()=>{}));',
  });
  assertSucceeded(start());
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

test("interruption just after applying the resolution does not apply it twice", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0",()=>{});';
  const { start, resume, f, worktree, read } = setup({
    implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
    resolve: [{ files: { [path]: merged } }],
  });
  const real = spawnSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).stdout.trim();
  interceptGit(
    f,
    `if [ "$1" = apply ] && [ "$3" = - ] && [ "$PWD" = '${worktree}' ]; then '${real}' "$@" && exit 1; fi`,
  );
  assertStopped(start(), "verification-failed");
  assert.equal(read(path), merged);
  assert.equal(launchRecord(worktree).integration, undefined);
  interceptGit(f, "");
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(read(path), merged);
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
  test("zero cases before integration: " + mode, () => {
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
    const { start, resume, worktree, roles } = setup(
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
    const first = assertStopped(start(), "verification-technical");
    assert.match(
      String(first.detail),
      superclass
        ? /superclass is not a constructor/
        : /Cannot find (module|package)/,
    );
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
    assert.ok(!roles().includes("self"));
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
  assert.ok(!roles().some((role) => role === "self" || role === "independent"));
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
