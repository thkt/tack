import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../../../scripts/launch-state.ts";
import { verify } from "../../../scripts/verification/verify.ts";
import {
  editId,
  ISSUE_REPLY,
  launchRecord,
  useLaunchFixture,
} from "../../fixtures/_launch-fixture.ts";
import {
  rechecked,
  verified,
  finding,
  draft,
  comparison,
  casesSource,
  addedCase,
  fixedTwo,
} from "../_replies.ts";
import { verificationRetryWorktree, numbersPath } from "../_verification.ts";

useLaunchFixture();

const wrongTwo = {
  ...finding("test", "two must equal two", [numbersPath]),
  targets: [
    {
      path: numbersPath,
      name: "two",
    },
  ],
};

for (const mode of [
  "append",
  "extra expression",
  "too many replacements",
  "expectation",
  "return",
  "no new case",
]) {
  test("correction protects other assertions: " + mode, async () => {
    const worktree = verificationRetryWorktree();
    let turn = 0;
    const coverage = ["append", "return", "no new case"].includes(mode);
    const original = coverage ? fixedTwo : casesSource;
    const problem = await verify(
      preparedAt(worktree)!,
      ISSUE_REPLY.body,
      async (dir, prompt) => {
        const write = (source: string) =>
          writeFileSync(join(dir, numbersPath), source);
        if (++turn === 1) {
          write(original);
          return verified;
        }
        if (turn === 2)
          return comparison(
            "c",
            coverage ? finding("coverage", "three", [numbersPath]) : wrongTwo,
          ).reply;
        if (turn === 4) {
          assert.match(prompt, /"assertions":"1"/);
          assert.match(prompt, /"baseline"/);
          return rechecked("c2").reply;
        }
        if (mode === "no new case")
          return draft("v2", "three", [], {
            [numbersPath]: { append: "void 0;\n" },
          });
        if (mode === "append")
          return draft("v2", "three", [], {
            [numbersPath]: { append: addedCase },
          });
        if (mode === "expectation")
          return draft("v2", "numbers", [], {
            [numbersPath]: { replace: ["expect(2).toBe(2)"] },
          });
        if (mode === "extra expression")
          return draft("v2", "numbers", [], {
            [numbersPath]: {
              replace: [
                "expect(2).toBe(2)); test('other',()=>expect(3).toBe(3)",
              ],
            },
          });
        if (mode === "too many replacements")
          return draft("v2", "numbers", [], {
            [numbersPath]: {
              replace: ["expect(2).toBe(2)", "expect(0).toBe(1)"],
            },
          });
        const invalid = (fixedTwo + (coverage ? addedCase : "")).replace(
          "  expect(1)",
          "  return;\n  expect(1)",
        );
        write(invalid);
        return draft("v2", "numbers");
      },
    );
    if (mode === "no new case") {
      assert.match(
        String(problem?.detail),
        /No new independent case: numbers\.test\.ts/,
      );
      assert.equal(turn, 3);
    } else if (mode === "append" || mode === "expectation") {
      assert.equal(problem, null);
      assert.equal(turn, 4);
    } else if (mode !== "return") {
      assert.match(
        String(problem?.detail),
        /Invalid replacement: numbers\.test\.ts/,
      );
      const { history } = launchRecord(worktree).verification as {
        history: { dir: string };
      };
      assert.equal(
        readFileSync(join(history.dir, numbersPath), "utf8"),
        original,
      );
      assert.equal(turn, 3);
    } else {
      assert.match(
        String(problem?.detail),
        /Invalid correction scope.*numbers.test.ts.*return;/s,
      );
      const history = (
        launchRecord(worktree).verification as {
          history: {
            original: { patch: string };
            failure: { rejected: { patch: string } };
          };
        }
      ).history;
      assert.equal(history.original.patch.includes("return;"), false);
      assert.match(history.failure.rejected.patch, /return;/);
      assert.equal(turn, 3);
    }
  });
}

for (const [path, reason] of [
  ["other.test.ts", "Invalid append"],
  ["../outside.test.ts", "Invalid edit"],
  [".git/hidden.test.ts", "Invalid parent"],
] as const) {
  test(
    "a rejected proposal leaves even its approved replacement untouched: " +
      path,
    async () => {
      const worktree = verificationRetryWorktree();
      const result = await verify(
        preparedAt(worktree)!,
        ISSUE_REPLY.body,
        async (dir, _, role) => {
          if (role === "draft") {
            writeFileSync(join(dir, numbersPath), casesSource);
            return verified;
          }
          if (role === "comparison") return comparison("c", wrongTwo).reply;
          assert.equal(role, "correction");
          return draft("v2", "two", [], {
            [numbersPath]: { replace: ["expect(2).toBe(2)"] },
            [path]: { append: addedCase },
          });
        },
      );
      assert.ok(result?.detail.includes(reason + ": " + path), result?.detail);
      const { history } = launchRecord(worktree).verification as {
        history: { dir: string };
      };
      assert.equal(
        readFileSync(join(history.dir, numbersPath), "utf8"),
        casesSource,
      );
    },
  );
}

test("a new case cannot make an existing passing case stop executing its assertion", async () => {
  const worktree = verificationRetryWorktree();
  const original = fixedTwo
    .replace('test("one"', 'let enabled = true;\ntest("one"')
    .replace("  expect(1)", "  if (!enabled) return;\n  expect(1)");
  let turn = 0;
  const result = await verify(
    preparedAt(worktree)!,
    ISSUE_REPLY.body,
    async (dir) => {
      const path = join(dir, numbersPath);
      if (++turn === 1) {
        writeFileSync(path, original);
        return verified;
      }
      if (turn === 2)
        return comparison("c", finding("coverage", "three", [numbersPath]))
          .reply;
      return draft("v2", "three", [], {
        [numbersPath]: { append: "enabled = false;\n" + addedCase },
      });
    },
  );
  assert.match(
    JSON.parse(result!.detail).technical,
    /Changed unrelated case: .*"one".*"assertions":"1".*"assertions":"0"/,
  );
  assert.equal(turn, 3);
});

for (const mode of [
  "absent",
  "empty",
  "path",
  "missing path",
  "swapped path",
  "ambiguous",
  "duplicate",
  "overlap",
  "title",
  "shared",
]) {
  test(
    "validate correction targets before spending a turn " + mode,
    async () => {
      const worktree = verificationRetryWorktree();
      const path = numbersPath;
      const original =
        'import {test,expect} from "bun:test"; const n=1; test("a",()=>expect(n).toBe(2));test("b",()=>expect(n).toBe(2));';
      const target = {
        path,
        name: "a",
        id: editId(path, original, "const n=1;"),
      };
      const paths = mode.endsWith(" path") ? [path, "second.test.ts"] : [path];
      const targets = {
        "missing path": [target],
        "swapped path": [target, { ...target, path: "third.test.ts" }],
        absent: undefined,
        empty: [],
        path: [{ ...target, path: "other.test.ts" }],
        ambiguous: [{ ...target, id: "unknown" }],
        title: [{ ...target, replacement: { name: "renamed" } }],
        duplicate: [target, target],
        overlap: [target, { ...target, id: editId(path, original, "n=1") }],
        shared: [target, { ...target, name: "b" }],
      }[mode];
      let count = 0;
      const problem = await verify(
        preparedAt(worktree)!,
        ISSUE_REPLY.body,
        async (dir) => {
          if (++count === 1) {
            writeFileSync(join(dir, path), original);
            return verified;
          }
          if (count === 2)
            return comparison("c", {
              ...finding("test", "both", paths),
              targets,
            }).reply;
          if (count === 3) {
            return draft("v2", "both", [], {
              [path]: { replace: ["const n=2;"] },
            });
          }
          return rechecked("c2").reply;
        },
      );
      if (mode === "shared") assert.equal(problem, null);
      else {
        assert.equal(count, 2);
        assert.equal(
          (
            launchRecord(worktree).verification as {
              history: { phase: string };
            }
          ).history.phase,
          "draft",
        );
        assert.match(String(problem?.detail), /target/i);
      }
    },
  );
}
