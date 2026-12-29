import { isDeepStrictEqual } from "node:util";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  checkedPackage,
  roundWorker,
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeRounds,
  IMPLEMENTED,
  resolution,
  ISSUE_REPLY,
  launchRecord,
  useLaunchFixture,
  assertNoReview,
} from "../../fixtures/launcher.ts";
import { verified } from "../fixtures/replies.ts";
import { stubBun, setup, boundary, limitSource } from "../fixtures/setup.ts";

useLaunchFixture();

for (const mode of ["pass", "modified copy", "load"]) {
  test("independent test imports new API: " + mode, () => {
    const path = "limit.test.ts";
    const testSource = boundary.replace("./value", "./limit");
    const { start, f, roles } = setup({
      verify: [{ files: { [path]: testSource }, reply: verified }],
      implement: [
        {
          ...IMPLEMENTED,
          files: mode === "load" ? {} : { "limit.ts": limitSource },
        },
      ],
    });
    if (mode === "modified copy")
      stubBun(
        f,
        'if [ -f .git/implementation.patch ] && [ "$2" = ./limit.test.ts ]; then echo >> limit.test.ts; fi',
      );
    const result = start();
    if (mode === "pass") assertSucceeded(result);
    else {
      const stop = assertStopped(result, "verification-technical");
      assert.ok(
        String(stop.detail).endsWith(
          mode === "load"
            ? "Invalid joined result: limit.test.ts"
            : "Tests changed the copy.",
        ),
        String(stop.detail),
      );
      assertNoReview(roles());
    }
  });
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
  fakeRounds(f, {
    resolve: [resolution(path, original, merged)],
    ...CLEAN_REVIEWS,
  });
  assertSucceeded(resume());
  assert.equal(read(path), merged);
  const mapping = JSON.parse(
    readFileSync(join(f.logs, "mapping-input"), "utf8"),
  );
  assert.deepEqual(
    mapping.changes
      .filter((c: { blob?: string }) => c.blob)
      .map((c: { from: string }) => c.from)
      .sort(),
    ["implementation", "independent"],
  );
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

test("shared failures outside the agreement stop until the environment is repaired", () => {
  const { start, resume, roles, f } = setup({}, false, ISSUE_REPLY.body, {
    "existing.test.ts":
      'import {test,expect} from "bun:test"; console.warn("unrelated warning"); test("environment",()=>expect(process.env.JOIN_READY).toBe("yes"));',
  });
  const stop = assertStopped(
    start({ JOIN_READY: "no" }),
    "verification-technical",
    "retry",
  );
  const input = readFileSync(join(f.logs, "mapping-input"), "utf8");
  const [, [row]] = JSON.parse(input).files.find(
    ([path]: [string]) => path === "existing.test.ts",
  );
  assert.equal(row[2], "environment");
  assert.match(row[6], /Expected:.*yes/s);
  assert.match(row[6], /Received:.*no/s);
  assert.doesNotMatch(input, /unrelated warning/);
  const detail = String(stop.detail);
  const { failures, references } = JSON.parse(
    detail.slice(detail.indexOf("{")),
  );
  assert.partialDeepStrictEqual(failures, [
    { path: "existing.test.ts", name: "environment" },
  ]);
  assert.deepEqual(roles().sort(), ["implement", "verify"]);
  for (const side of ["independent", "implementation", "joined"]) {
    const runs = JSON.parse(readFileSync(references[side].file, "utf8"));
    assert.equal(
      runs.find((item: { path: string }) => item.path === "existing.test.ts")
        .code,
      1,
    );
  }
  assertSucceeded(resume({ JOIN_READY: "yes" }));
  const next = JSON.parse(readFileSync(join(f.logs, "mapping-runs"), "utf8"));
  for (const side of ["independent", "implementation", "joined"]) {
    assert.notEqual(next[side], references[side].file);
    const runs = JSON.parse(readFileSync(next[side], "utf8"));
    assert.equal(
      runs.find((item: { path: string }) => item.path === "existing.test.ts")
        ?.code,
      side === "joined" ? 0 : undefined,
    );
  }
  assert.deepEqual(roles().sort(), [
    "implement",
    "independent",
    "self",
    "verify",
  ]);
});

for (const targeted of [true, false]) {
  test(
    "shared failures still allow repair for " +
      (targeted ? "a required case" : "a joined-only failure"),
    () => {
      const existing = `import {test,expect} from "bun:test";
        import {existsSync} from "node:fs";
        test("existing",()=>expect(existsSync("fixed")).toBe(true));`;
      const joinedOnly = `test("joined",()=>expect(!existsSync(".git/implementation.patch") || existsSync("fixed")).toBe(true));`;
      const { start, roles } = setup(
        {
          implement: [
            targeted
              ? {
                  ...IMPLEMENTED,
                  files: { "existing.test.ts": existing + "\n" },
                }
              : IMPLEMENTED,
          ],
          continue: [{ ...IMPLEMENTED, files: { fixed: "yes" } }],
        },
        false,
        ISSUE_REPLY.body,
        { "existing.test.ts": targeted ? existing : existing + joinedOnly },
      );
      assertSucceeded(start());
      assert.equal(roles().filter((role) => role === "continue").length, 1);
    },
  );
}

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
  const calls = roles().slice(0, 3);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assert.equal(calls.at(-1), "continue");
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "continue"],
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
    resolve: [resolution(path, original, sampleTest("verify 0"))],
  });
  const failure = assertStopped(start(), "verification-technical");
  assert.match(String(failure.detail), /implementation to joined: .*branch/);
  assertNoReview(roles());
  assert.equal(read(path), original);
  fakeRounds(f, {
    resolve: [resolution(path, original, merged)],
    ...CLEAN_REVIEWS,
  });
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

for (const [mode, reason] of [
  ["missing", "independent to joined"],
  ["skip", "independent to joined"],
  ["joined duplicate", "Duplicate joined case"],
  ["branch duplicate", "implementation to joined"],
  ["unchanged", null],
] as const) {
  test(
    "original existing case in another file with the same name: " + mode,
    () => {
      const path = "existing & other_test.ts";
      const original = `import {test} from "bun:test"; import {mode} from "./helper";
        test("always",()=>{});
        if(mode!=="missing") test.skipIf(mode==="skip")("verify 0",()=>{});
        import {existsSync} from "node:fs";
        const merged = existsSync(new URL("./result.test.ts", import.meta.url));
        if(merged && mode==="joined duplicate" || !merged && mode==="branch duplicate") test("verify 0",()=>{});`;
      const { start, roles } = setup(
        {
          implement: [
            {
              ...IMPLEMENTED,
              files: {
                "helper.ts": 'export const mode = "' + mode + '";',
                [path]: original + '\ntest("added",()=>{});',
              },
            },
          ],
        },
        false,
        ISSUE_REPLY.body,
        { "helper.ts": 'export const mode = "base";', [path]: original },
      );
      if (!reason) assertSucceeded(start());
      else {
        const stop = assertStopped(start(), "verification-technical");
        assert.ok(
          String(stop.detail).endsWith(
            reason + ': ["existing & other_test.ts","","verify 0"]',
          ),
          String(stop.detail),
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
      const [path, rows] = data.files[0];
      assert.equal(path, "limit.test.ts");
      assert.deepEqual(rows[0].slice(0, 3), [0, "F-P", "limit"]);
      assert.ok(
        JSON.stringify(data.changes).includes(
          disabled ? "helper.ts" : "value.ts",
        ),
      );
      assert.deepEqual(
        data.changes.filter((c: { kind?: string }) => c.kind),
        disabled
          ? [
              {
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
    {
      implement: [
        {
          ...IMPLEMENTED,
          files: {
            "a.test.ts": file("a"),
            "b.test.ts": file("b"),
            "c.test.ts": file("c"),
          },
        },
      ],
    },
    false,
    undefined,
    {
      "a.test.ts": file("a") + "\n",
      "b.test.ts": file("b") + "\n",
    },
  );
  assertSucceeded(start({ LAUNCH_TEST_JOBS: "2" }));
  const paths = JSON.parse(readFileSync(join(f.logs, "mapping-runs"), "utf8"));
  for (const key of ["independent", "implementation", "joined"]) {
    const runs = JSON.parse(readFileSync(paths[key], "utf8"));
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

const conflictPath = "result.test.ts";
const clause = "Change limit from 9 to 10.";
const oldBoundary = boundary.replace("toBe(10)", "toBe(9)");

function conflictingLimit(side: string, reply: Record<string, unknown>) {
  return setup(
    {
      verify: [
        {
          files: {
            [conflictPath]: side === "independent" ? oldBoundary : boundary,
          },
          reply: verified,
        },
      ],
      implement: [
        {
          ...IMPLEMENTED,
          files: {
            "value.ts": limitSource,
            [conflictPath]: side === "implementation" ? oldBoundary : boundary,
          },
        },
      ],
      resolve: [{ reply }],
    },
    false,
    ISSUE_REPLY.body + "\n- " + clause,
    { "value.ts": "export const limit = 9;" },
  );
}

test("a reported contradiction waits for a decision across resume without another resolver", () => {
  const { start, resume, f, roles } = conflictingLimit("independent", {
    files: {},
    findings: [{ path: conflictPath, conflicting_expectations: "9 versus 10" }],
  });
  const first = assertStopped(start(), "test-conflict", "ask");
  assert.deepEqual(first.next, { action: "ask", condition: "expected-result" });
  assert.match(String(first.detail), /9 versus 10/);
  fakeRounds(f, {
    resolve: [resolution(conflictPath, oldBoundary, boundary)],
    ...CLEAN_REVIEWS,
  });
  const second = assertStopped(resume(), "test-conflict", "ask");
  assert.equal(second.detail, first.detail);
  assertNoReview(roles());
});

for (const side of ["implementation", "independent"]) {
  test(
    "audit a corrected " +
      side +
      " expectation after interruption even when base agrees with the error",
    () => {
      const correction = {
        path: conflictPath,
        side,
        clause,
        evidence: "limit: 9 at base, agreement requires 10",
      };
      const { start, resume, f, read, roles, worktree } = conflictingLimit(
        side,
        {
          files: {
            [conflictPath]:
              side === "independent"
                ? null
                : [{ before: "toBe(9)", after: "toBe(10)" }],
          },
          corrections: [correction],
          findings: [],
        },
      );
      writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
      assertStopped(start(), "verification-failed");
      assertNoReview(roles());
      fakeRounds(f, CLEAN_REVIEWS);
      assertSucceeded(resume());
      const mapping = JSON.parse(
        readFileSync(join(f.logs, "mapping-input"), "utf8"),
      );
      assert.equal(mapping.base, launchRecord(worktree).base);
      assert.ok(
        mapping.changes.some((row: { correction?: unknown }) =>
          isDeepStrictEqual(row.correction, correction),
        ),
      );
      assert.equal(read(conflictPath), boundary);
      for (const role of ["verify", "implement"])
        assert.equal(roles().filter((r) => r === role).length, 1);
    },
  );
}

test("a resolver cannot replace an existing file with full source", () => {
  const { start, read } = conflictingLimit("implementation", {
    files: { [conflictPath]: boundary },
    corrections: [],
    findings: [],
  });
  assert.match(
    String(assertStopped(start(), "test-conflict").detail),
    /Invalid resolution:/,
  );
  assert.equal(read(conflictPath), oldBoundary);
});
test("a passing corrected test still requires evidence and independent approval", () => {
  const correction = {
    path: conflictPath,
    side: "independent",
    clause,
    evidence: "limit 9 becomes 10",
  };
  const proposal = {
    files: { [conflictPath]: null },
    findings: [],
    corrections: [correction],
  };
  const { start, resume, f, roles, worktree } = conflictingLimit(
    "independent",
    {
      ...proposal,
      corrections: [{ ...correction, clause: "not in the agreement" }],
    },
  );
  const conflict = assertStopped(start(), "test-conflict", "resume");
  assert.match(String(conflict.detail), /Invalid expectation correction/);
  fakeRounds(f, { resolve: [{ reply: proposal }], ...CLEAN_REVIEWS });
  roundWorker(f, {
    mapping: "data.changes = data.changes.filter(row => !row.correction);",
  });
  const incomplete = assertStopped(resume(), "verification-technical");
  assert.match(String(incomplete.detail), /Incomplete audit or invalid tests/);
  assertNoReview(roles());
  assert.equal(launchRecord(worktree).integration, undefined);
});

test("Git keeps identical and disjoint changes; resolver must answer every remaining conflict", () => {
  const line = (n: number) => `test("case ${n}",()=>{});\n`;
  const base =
    sampleTest("base") + Array.from({ length: 12 }, (_, i) => line(i)).join("");
  const left = base.replace('test("case 1"', line(21) + 'test("case 1"');
  const right = base.replace('test("case 9"', line(29) + 'test("case 9"');
  const names = ["one.test.ts", "two.test.ts"];
  const files = (text: string) => ({
    "same.test.ts": sampleTest("same"),
    ...Object.fromEntries(names.map((path) => [path, sampleTest(text)])),
  });
  const merged = sampleTest("left") + 'test("right",()=>{});\n';
  const { start, resume, f, read } = setup(
    {
      verify: [
        { files: { ...files("left"), "both.test.ts": left }, reply: verified },
      ],
      implement: [
        { ...IMPLEMENTED, files: { ...files("right"), "both.test.ts": right } },
      ],
      resolve: [resolution("one.test.ts", sampleTest("right"), merged)],
    },
    false,
    ISSUE_REPLY.body,
    { "both.test.ts": base },
  );
  assert.match(
    String(assertStopped(start(), "test-conflict").detail),
    /Invalid resolution reply/,
  );
  assert.equal(read("one.test.ts"), sampleTest("right"));
  fakeRounds(f, {
    resolve: [
      {
        reply: {
          files: {
            "one.test.ts": [
              {
                before: 'test("right", () => {});',
                after: 'test("left", () => {});\ntest("right",()=>{});',
              },
            ],
            "two.test.ts": [{ before: sampleTest("right"), after: merged }],
          },
          corrections: [],
          findings: [],
        },
      },
    ],
    ...CLEAN_REVIEWS,
  });
  assertSucceeded(resume());
  assert.equal(
    read("both.test.ts"),
    left.replace('test("case 9"', line(29) + 'test("case 9"'),
  );
  assert.equal(read("same.test.ts"), sampleTest("same"));
  assert.equal(read("one.test.ts"), merged);
  assert.equal(read("two.test.ts"), merged);
});

for (const mode of [
  "valid",
  "ambiguous",
  "same session",
  "interrupt",
  "reject",
  "static",
  "drift",
])
  test("audit corrects an uncontested expectation once: " + mode, () => {
    const pkg = checkedPackage("exit 0");
    const manifest = JSON.parse(pkg["package.json"]);
    manifest.scripts["check:static"] =
      "if grep -q 'toBe(10)' result.test.ts 2>/dev/null; then echo 'value.ts:1: error'; exit 1; fi";
    const { start, resume, worktree, f, read, roles } = setup(
      {
        verify: [{ files: { [conflictPath]: oldBoundary }, reply: verified }],
        implement: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
      },
      mode === "static",
      ISSUE_REPLY.body + "\n- " + clause,
      {
        "value.ts": "export const limit = 9;",
        ...(mode === "static" && {
          ...pkg,
          "package.json": JSON.stringify(manifest),
        }),
      },
    );
    const correction = {
      path: conflictPath,
      side: "independent",
      clause,
      evidence: "limit: agreement changes 9 to 10",
      before: mode === "ambiguous" ? "t" : "toBe(9)",
      after: mode === "reject" ? "toBe(11)" : "toBe(10)",
    };
    roundWorker(f, {
      mapping: `
 const second=data.changes.some(c=>c.correction);
 fs.appendFileSync(logs+"/audit-count","x");
 if(!second||${mode === "reject"}){

 fs.writeFileSync(logs+"/first-audit-dir",process.cwd());
 const id=cases.find(c=>c.status.endsWith("F")).id;
 const row={id,verdict:"verification",evidence:"obsolete value"};
 process.stdout.write(JSON.stringify({type:"result",session_id:second?"audit-2":"${mode === "same session" ? "mapper" : "initial-audit"}",result:JSON.stringify({
 conditions:[{...row,id:0,caseIds:[id]}],failures:[row],changes:data.changes.map((_,id)=>({id,verdict:"preserved",evidence:"unchanged"})),corrections:[${JSON.stringify(correction)}],evidence:"obsolete value"})}));
 process.exit(0);
 }
 if(${mode === "interrupt"}) fs.writeFileSync(logs+"/interrupt-mapping","implement");
 `,
    });
    if (mode === "drift") {
      stubBun(
        f,
        `if [ -f .git/implementation.patch ] && [ "$1" = test ] && grep -q 'toBe(10)' result.test.ts; then echo concurrent > "${worktree}/CHANGE.md"; fi`,
      );
      assertStopped(start(), "verification-technical");
      assert.equal(read("CHANGE.md"), "concurrent\n");
      assertNoReview(roles());
      return;
    }
    if (mode === "static") {
      assertStopped(start(), "test-conflict");
      assertNoReview(roles());
      return;
    }
    if (mode === "reject") {
      for (const run of [start, resume]) {
        assertStopped(run(), "test-conflict", "ask");
        assert.equal(readFileSync(join(f.logs, "audit-count"), "utf8"), "xx");
      }
      assertNoReview(roles());
      return;
    }
    if (mode === "interrupt") {
      assertStopped(start(), "verification-failed");
      assertNoReview(roles());
    } else if (mode !== "valid") {
      assertStopped(
        start(),
        mode === "ambiguous" ? "verification-conflict" : "verification-failed",
      );
      assertNoReview(roles());
      return;
    }
    assertSucceeded(mode === "interrupt" ? resume() : start());
    assert.equal(
      readFileSync(join(f.logs, "audit-count"), "utf8"),
      mode === "interrupt" ? "xxx" : "xx",
    );
    assert.equal(read(conflictPath), boundary);
    const initial = readFileSync(join(f.logs, "first-audit-dir"), "utf8");
    assert.equal(
      readFileSync(join(initial, conflictPath), "utf8"),
      oldBoundary,
    );
    const input = JSON.parse(
      readFileSync(join(f.logs, "mapping-input"), "utf8"),
    );
    assert.ok(
      input.changes.some((row: { correction: unknown }) =>
        isDeepStrictEqual(row.correction, correction),
      ),
    );
  });

test("a test-only change can join an empty implementation and replace a renamed test", () => {
  const { start, f, read, worktree } = setup(
    {
      verify: [
        {
          files: {
            "new.test.ts": sampleTest("existing") + 'test("new",()=>{});\n',
          },
          reply: verified,
        },
      ],
      implement: [{ ...IMPLEMENTED, change: false }],
    },
    false,
    ISSUE_REPLY.body,
    { "old.test.ts": sampleTest("existing") },
  );
  roundWorker(f, {
    beforeReply: 'if(role==="verify") fs.unlinkSync("old.test.ts");',
  });
  assertSucceeded(start());
  assert.equal(existsSync(join(worktree, "old.test.ts")), false);
  assert.match(read("new.test.ts"), /existing/);
  const mapping = JSON.parse(
    readFileSync(join(f.logs, "mapping-input"), "utf8"),
  );
  assert.deepEqual(mapping.required, ["new.test.ts"]);
  assert.ok(
    mapping.changes.some((r: { path: string }) => r.path === "old.test.ts"),
  );
});
