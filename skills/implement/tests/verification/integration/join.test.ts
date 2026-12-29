import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { compareCases } from "../../../scripts/verification/join.ts";
import { junitReport } from "../../../scripts/proof.ts";
import {
  roundWorker,
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeRounds,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  useLaunchFixture,
  assertNoReview,
} from "../../fixtures/_launch-fixture.ts";
import { verified } from "../_replies.ts";
import { stubBun, setup, boundary, limitSource } from "../_verification.ts";

useLaunchFixture();

for (const mode of ["pass", "skip", "missing", "duplicate", "load"]) {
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
    if (mode !== "pass" && mode !== "load") {
      const replacement = (
        {
          skip: testSource.replace('test("', 'test.skip("'),
          missing: "",
          duplicate: testSource + 'test("limit",()=>{});',
        } as Record<string, string>
      )[mode];
      stubBun(
        f,
        'if [ -f .git/implementation.patch ] && [ "$2" = ./limit.test.ts ]; then echo ' +
          JSON.stringify(replacement) +
          " > limit.test.ts; fi",
      );
    }
    const result = start();
    if (mode === "pass") assertSucceeded(result);
    else {
      assertStopped(result, "verification-technical");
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
  fakeRounds(f, { resolve: [{ files: { [path]: merged } }], ...CLEAN_REVIEWS });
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
    resolve: [{ files: { [path]: sampleTest("verify 0") } }],
  });
  const failure = assertStopped(start(), "verification-technical");
  assert.match(String(failure.detail), /implementation to joined: .*branch/);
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
        (mode === "skip"
          ? "independent to joined: "
          : "Duplicate joined case: ") +
          '["existing & other_test.ts","","verify 0"]',
      );
    },
  );
}

for (const mode of ["missing", "branch duplicate", "unchanged"]) {
  test(
    "original existing case in another file with the same name: " + mode,
    () => {
      const path = "existing & other_test.ts";
      const original = `import {test} from "bun:test"; import {mode} from "./helper";
        test("always",()=>{});
        if(mode!=="missing") test("verify 0",()=>{});
        import {existsSync} from "node:fs";
        const merged = existsSync(new URL("./result.test.ts", import.meta.url));
        if(!merged && mode==="branch duplicate") test("verify 0",()=>{});`;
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
