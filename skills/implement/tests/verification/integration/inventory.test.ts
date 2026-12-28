import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  editId,
  replayFixture,
  fakeRounds,
  CLEAN_REVIEWS,
  type Script,
  useLaunchFixture,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  launchRecord,
  assertNoReview,
} from "../../fixtures/_launch-fixture.ts";
import {
  verified,
  finding,
  draft,
  comparison,
  addedCase,
  fixedTwo,
} from "../_replies.ts";
import {
  limitRecheck,
  setup,
  boundary,
  limitSource,
  numbersPath,
} from "../_verification.ts";

useLaunchFixture();

const ordinary = 'test("ordinary", () => expect(value.allowed(9)).toBe(true));';
const limit = "export const limit = () => 10;";
for (const [name, original, api, expected] of [
  ["ordinary", ordinary, limit, ["limit", "ordinary"]],
  ["alone", "", limit, ["limit"]],
  [
    "lost",
    "if (!value.limit) " + ordinary,
    limit,
    /Missing, duplicate or unexecuted original cases/,
  ],
  [
    "unhandled",
    ordinary,
    "",
    /Unhandled error outside a testcase in limit\.test\.ts/,
  ],
] as const) {
  test("independent baseline calls the new API in describe: " + name, () => {
    const path = "limit.test.ts";
    const source = `import {describe, test, expect} from "bun:test";
import * as value from "./value";
${original}
describe("new API", () => {
  const limit = value.limit();
  test("limit", () => expect(limit).toBe(10));
});`;
    const { start, roles, worktree } = setup(
      {
        verify: [{ files: { [path]: source }, reply: verified }],
        implement: [
          {
            ...IMPLEMENTED,
            files: {
              "value.ts": "export const allowed = (n:number) => n <= 10;" + api,
            },
          },
        ],
      },
      true,
      "Add a limit function returning 10 to value.ts.",
    );
    const result = start();
    if (expected instanceof RegExp) {
      const stopped = assertStopped(result, "verification-technical");
      assert.match(String(stopped.detail), expected);
      assertNoReview(roles());
      return;
    }
    assertSucceeded(result);
    const integration = launchRecord(worktree).integration as {
      files: { path: string; cases: { name: string }[] }[];
    };
    const names = integration.files
      .find((file) => file.path === path)
      ?.cases.map((item) => item.name);
    assert.deepEqual(names?.sort(), expected);
    assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  });
}

test("joined execution preserves original cases when a new import blocked the entire file on base", () => {
  const path = "limit.test.ts";
  const source =
    'import {test,expect} from "bun:test"; import {existsSync} from "node:fs"; if (!existsSync("implemented")) test("original",()=>expect(1).toBe(1));\n';
  const { start, resume, roles } = setup(
    {
      verify: [
        { files: { [path]: source }, reply: verified },
        {
          reply: draft("v2", "limit", [], {
            [path]: {
              append: boundary.replace(
                'import {test,expect} from "bun:test"; ',
                "",
              ),
            },
          }),
        },
      ],
      compare: [
        comparison("c", finding("coverage", "limit", [path])),
        limitRecheck(path, "new API", "value.ts lacks the agreed limit export"),
      ],
      implement: [
        {
          ...IMPLEMENTED,
          files: { "value.ts": limitSource, implemented: "yes" },
        },
      ],
    },
    true,
    "Add a named export limit to value.ts with numeric value 10.",
  );
  assertStopped(start(), "verification-technical");
  const problem = assertStopped(resume(), "verification-technical");
  assert.match(
    String(problem.detail),
    /Missing, duplicate or unexecuted original cases/,
  );
  assertNoReview(roles());
});

const path = "combined.test.ts";
const keep =
  'import {test,describe,expect} from "bun:test"; test("keep",()=>expect(1).toBe(1));\n';
const extra =
  'import {limit} from "./value"; test("limit",()=>expect(limit).toBe(10));';
const branch = 'test("branch",()=>expect(3).toBe(3));';
const otherSuite =
  'import {existsSync} from "node:fs"; describe("other",()=>{if(!existsSync(".git/implementation.patch")) test("unsupported",()=>expect(2).toBe(2));});\n';
function interruptedInventory({
  conflict = false,
  source = limitSource,
  rename,
  suite = "",
  addition = extra,
}: {
  conflict?: boolean;
  source?: string;
  rename?: string | null;
  suite?: string;
  addition?: string;
}) {
  const old = 'test("unsupported",()=>expect(0).toBe(0));';
  const remove = rename !== undefined;
  const before = keep + suite + (remove ? old : "");

  const findings: unknown[] = [finding("coverage", "limit", [path])];
  if (remove) {
    const correction = finding("test", "unsupported", [path]);
    findings.push({
      ...correction,
      targets: [
        {
          path,
          name: "unsupported",
          id: editId(path, before, rename ? '"unsupported"' : old),
          suite: "",
          replacement: rename ? { name: rename, suite: "" } : null,
        },
      ],
    });
  }
  const script: Script = {
    verify: [
      { files: { [path]: before }, reply: verified },
      {
        reply: draft("v2", "limit", [], {
          [path]: {
            replace: remove
              ? [rename ? JSON.stringify(rename) : ""]
              : undefined,
            append: "\n" + addition,
          },
        }),
      },
    ],
    compare: [
      comparison("c", ...findings),
      limitRecheck(path, "new API", "limit missing", findings.length),
    ],
    implement: [
      {
        ...IMPLEMENTED,
        files: {
          "value.ts": source,
          ...(conflict ? { [path]: keep + branch } : {}),
        },
      },
    ],
  };
  const { f, start, resume, roles } = setup(
    script,
    true,
    "Add a named export limit to value.ts with numeric value 10.",
  );
  assertStopped(start(), "verification-technical");
  return { ...f, script, resume, roles };
}
const beforeResolution = replayFixture(() =>
  interruptedInventory({ conflict: true }),
);
const noop = 'test("limit",()=>{});';
for (const [label, resolution, prepare, accepted] of [
  ["drop", "", beforeResolution],
  ["swap", 'test("unrelated",()=>{});', beforeResolution],
  ["noop", noop, beforeResolution],
  [
    "failing noop",
    noop,
    () =>
      interruptedInventory({
        conflict: true,
        source: limitSource.replace("10", "9"),
      }),
  ],
  ["merge", extra, beforeResolution, true],
] as const) {
  test("deferred correction inventory " + label, () => {
    const f = prepare();
    fakeRounds(f, {
      ...CLEAN_REVIEWS,
      ...f.script,
      resolve: [{ files: { [path]: keep + branch + resolution } }],
    });
    const result = f.resume();
    if (accepted) return void assertSucceeded(result);
    const stop = assertStopped(result, "verification-technical");
    assert.match(String(stop.detail), /limit/);
    assertNoReview(f.roles());
  });
}

for (const [label, input, error, reason = "verification-technical"] of [
  ["delete", { rename: null }],
  ["rename", { rename: "supported" }],
  ["keep", {}],
  [
    "alias",
    { rename: "keep" },
    /Duplicate correction destination.*keep/s,
    "verification-failed",
  ],
  [
    "skip",
    { addition: extra.replace('test("limit"', 'test.skip("limit"') },
    /limit/,
  ],
  ["lost suite", { rename: null, suite: otherSuite }, /other.*unsupported/s],
] as const) {
  test("deferred correction inventory " + label, () => {
    const { resume, roles } = interruptedInventory(input);
    const result = resume();
    if (!error) return void assertSucceeded(result);
    assert.match(String(assertStopped(result, reason).detail), error);
    assert.ok(
      !roles().some((role) =>
        ["self", "independent", "continue"].includes(role),
      ),
    );
  });
}

test("terminal correction evidence survives resume beside an expected regression", () => {
  const original = fixedTwo
    .replace('test("one"', 'let enabled=true; test("one"')
    .replace("  expect(1)", "  if (!enabled) return;\n  expect(1)");
  const { start, resume, roles, worktree } = setup({
    verify: [
      { files: { [numbersPath]: original }, reply: verified },
      {
        reply: draft("v2", "three", [], {
          [numbersPath]: {
            append:
              "enabled=false;\n" + addedCase.replace("toBe(3)", "toBe(4)"),
          },
        }),
      },
    ],
    compare: [comparison("c", finding("coverage", "three", [numbersPath]))],
  });
  const first = assertStopped(start(), "verification-failed");
  const history = (
    launchRecord(worktree).verification as {
      history: { phase: string; dir: string; baseline: unknown[] };
    }
  ).history;
  assert.equal(history.phase, "compared");
  assert.partialDeepStrictEqual(history, {
    failure: { reason: "verification-failed" },
  });
  assert.equal(history.baseline.length, 1);
  const copies = () =>
    readdirSync(join(history.dir, ".git")).filter((name) =>
      name.startsWith("verification-"),
    );
  const previous = copies();
  assert.equal(
    assertStopped(resume(), "verification-failed").detail,
    first.detail,
  );
  assert.deepEqual(copies(), previous);
  assert.deepEqual(
    roles().filter((role) => role !== "implement"),
    ["verify", "compare", "verify"],
  );
});
