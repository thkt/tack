/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  editId,
  useLaunchFixture,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  launchRecord,
} from "./_launch-fixture.ts";
import {
  assessments,
  verified,
  finding,
  draft,
  comparison,
  addedCase,
  fixedTwo,
} from "./_verification-replies.ts";
import {
  limitEvidence,
  setup,
  boundary,
  limitSource,
  numbersPath,
} from "./_verification.ts";

useLaunchFixture();

for (const mode of ["ordinary", "alone", "lost", "unhandled"]) {
  test("independent baseline calls the new API in describe: " + mode, () => {
    const path = "limit.test.ts";
    const ordinary =
      'test("ordinary", () => expect(value.allowed(9)).toBe(true));';
    const source = `import {describe, test, expect} from "bun:test";
import * as value from "./value";
${mode === "alone" ? "" : mode === "lost" ? "if (!value.limit) " + ordinary : ordinary}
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
              "value.ts":
                "export const allowed = (n:number) => n <= 10;" +
                (mode === "unhandled" ? "" : "export const limit = () => 10;"),
            },
          },
        ],
      },
      true,
      "Add a limit function returning 10 to value.ts.",
    );
    const result = start();
    if (mode === "lost" || mode === "unhandled") {
      const stopped = assertStopped(result, "verification-technical");
      assert.match(
        String(stopped.detail),
        mode === "lost"
          ? /Missing, duplicate or unexecuted original cases/
          : /Unhandled error outside a testcase in limit.test.ts/,
      );
      assert.ok(!roles().includes("self"));
      return;
    }
    assertSucceeded(result);
    const integration = launchRecord(worktree).integration as {
      files: { path: string; cases: { name: string }[] }[];
    };
    const names = integration.files
      .find((file) => file.path === path)
      ?.cases.map((item) => item.name);
    assert.deepEqual(
      names?.sort(),
      mode === "alone" ? ["limit"] : ["limit", "ordinary"],
    );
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
          files: {
            [path]:
              source +
              boundary.replace('import {test,expect} from "bun:test"; ', ""),
          },
          reply: draft("v2", "limit"),
        },
      ],
      compare: [
        comparison("c", finding("coverage", "limit", [path])),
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
  assert.ok(!roles().includes("self"));
});

for (const mode of [
  "delete",
  "rename",
  "skip",
  "drop",
  "swap",
  "noop",
  "failing noop",
  "merge",
  "alias",
  "lost suite",
  "keep",
]) {
  test("deferred correction inventory " + mode, () => {
    const path = "combined.test.ts";
    const keep =
      'import {test,describe,expect} from "bun:test"; test("keep",()=>expect(1).toBe(1));\n';
    const old = 'test("unsupported",()=>expect(0).toBe(0));';
    const extra =
      'import {limit} from "./value"; test("limit",()=>expect(limit).toBe(10));';
    const remove = ["delete", "rename", "alias", "lost suite"].includes(mode);
    const suite =
      mode === "lost suite"
        ? 'describe("other",()=>{if(!process.env.HIDE) test("unsupported",()=>expect(2).toBe(2));});\n'
        : "";
    const before = keep + suite + (remove ? old : "");
    const rename =
      mode === "rename"
        ? old.replace("unsupported", "supported")
        : mode === "alias"
          ? old.replace("unsupported", "keep")
          : "";
    const after =
      keep +
      suite +
      rename +
      "\n" +
      (mode === "skip"
        ? extra.replace('test("limit"', 'test.skip("limit"')
        : extra);
    const target = {
      path,
      name: "unsupported",
      suite: "",
      id: remove
        ? editId(path, before, rename ? '"unsupported"' : old)
        : undefined,
      replacement:
        mode === "alias"
          ? { name: "keep", suite: "" }
          : rename
            ? { name: "supported", suite: "" }
            : null,
    };
    const noop = mode === "noop" || mode === "failing noop";
    const conflict = noop || ["drop", "swap", "merge"].includes(mode);
    const branch = 'test("branch",()=>expect(3).toBe(3));';
    const { start, resume, roles, f } = setup(
      {
        verify: [
          { files: { [path]: before }, reply: verified },
          { files: { [path]: after }, reply: draft("v2", "limit") },
        ],
        compare: [
          comparison(
            "c",
            finding("coverage", "limit", [path]),
            ...(remove
              ? [
                  {
                    ...finding("test", "unsupported", [path]),
                    targets: [target],
                  },
                ]
              : []),
          ),
          {
            reply: {
              session_id: "c2",
              result: JSON.stringify({
                reason: "new API",
                outsideEvidence: limitEvidence(path),
                assessments: assessments(remove ? 2 : 1),
                expectedFailures: { [path]: "limit missing" },
                findings: [],
              }),
            },
          },
        ],
        implement: [
          {
            ...IMPLEMENTED,
            files: {
              "value.ts":
                mode === "failing noop"
                  ? limitSource.replace("10", "9")
                  : limitSource,
              ...(conflict ? { [path]: keep + branch } : {}),
            },
          },
        ],
        resolve: [
          {
            files: {
              [path]:
                keep +
                branch +
                (mode === "merge"
                  ? extra
                  : mode === "swap"
                    ? 'test("unrelated",()=>{});'
                    : noop
                      ? 'test("limit",()=>{});'
                      : ""),
            },
          },
        ],
      },
      true,
      "Add a named export limit to value.ts with numeric value 10.",
    );
    assertStopped(start(), "verification-technical");
    if (suite) {
      const bun = join(f.bin, "bun");
      writeFileSync(
        bun,
        readFileSync(bun, "utf8").replace(
          "exec ",
          "if [ -f .git/implementation.patch ]; then export HIDE=1; fi\nexec ",
        ),
      );
    }
    const result = resume();
    if (mode === "alias") {
      assert.match(
        String(assertStopped(result, "verification-failed").detail),
        /Duplicate correction destination.*keep/s,
      );
      assert.ok(
        !roles().some((role) =>
          ["self", "independent", "continue"].includes(role),
        ),
      );
    } else if (["delete", "rename", "keep", "merge"].includes(mode))
      assertSucceeded(result);
    else {
      const stop = assertStopped(result, "verification-technical");
      assert.match(
        String(stop.detail),
        suite ? /other.*unsupported/s : /limit/,
      );
      assert.ok(!roles().includes("self"));
    }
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
        files: {
          [numbersPath]:
            original +
            "enabled=false;\n" +
            addedCase.replace("toBe(3)", "toBe(4)"),
        },
        reply: draft("v2", "three"),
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
  assert.equal(history.phase, "correction-failed");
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
