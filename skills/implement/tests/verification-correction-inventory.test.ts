import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import { verify } from "../scripts/verification.ts";
import {
  editId,
  git,
  ISSUE_REPLY,
  launchRecord,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import {
  rechecked,
  verified,
  finding,
  draft,
  comparison,
  casesSource,
  addedCase,
  fixedTwo,
} from "./_verification-replies.ts";
import { verificationRetryWorktree, numbersPath } from "./_verification.ts";

useLaunchFixture();

const wrongTwo = {
  ...finding("test", "two must equal two", [numbersPath]),
  targets: [
    {
      path: numbersPath,
      name: "two",
      id: editId(numbersPath, casesSource, "expect(2).toBe(1)"),
    },
  ],
};

for (const mode of [
  "retry",
  "after",
  "omit",
  "expectation",
  "return",
  "no new case",
]) {
  test("correction protects other assertions: " + mode, async () => {
    const worktree = verificationRetryWorktree();
    let turn = 0;
    const coverage = ["retry", "return", "no new case"].includes(mode);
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
        const valid = fixedTwo + (coverage ? addedCase : "");
        const invalid = valid.replace("  expect(1)", "  return;\n  expect(1)");
        const { check: script } = JSON.parse(prompt.split("\n").at(-1)!);
        const check = () =>
          spawnSync("bun", [script, "scope"], {
            cwd: dir,
            encoding: "utf8",
          });
        if (mode === "no new case") {
          write(original + "void 0;\n");
          assert.equal(check().status, 0);
          const id = git(dir, "hash-object", numbersPath).trim();
          assert.equal(
            spawnSync("git", ["cat-file", "-e", id], { cwd: dir }).status,
            1,
          );
          return draft("v2", "three");
        }
        if (mode === "retry") {
          write(valid.replace("expect(1)", "expect(0)"));
          for (const args of [[], ["unknown"]]) {
            const invalid = spawnSync("bun", [script, ...args], {
              cwd: dir,
              encoding: "utf8",
            });
            assert.equal(invalid.status, 1);
            assert.match(invalid.stdout, /Expected sites, compare or scope/);
          }
          const bad = check();
          assert.equal(bad.status, 1);
          assert.match(bad.stdout, /numbers.test.ts.*append.*expect\(0\)/s);
        }
        if (mode === "retry" || mode === "after") {
          write(valid);
          const scope = check();
          assert.equal(scope.status, 0, scope.stdout + scope.stderr);
          assert.equal(scope.stdout, "");
        }
        write(mode === "retry" || mode === "expectation" ? valid : invalid);
        return draft("v2", "numbers");
      },
    );
    if (mode === "no new case") {
      assert.match(
        String(problem?.detail),
        /No new independent case: numbers\.test\.ts/,
      );
      assert.equal(turn, 3);
    } else if (mode === "retry" || mode === "expectation") {
      assert.equal(problem, null);
      assert.equal(turn, 4);
    } else {
      assert.match(
        String(problem?.detail),
        /Invalid correction scope.*numbers.test.ts.*return;/s,
      );
      const history = (
        launchRecord(worktree).verification as {
          history: { original: { patch: string }; rejected: { patch: string } };
        }
      ).history;
      assert.equal(history.original.patch.includes("return;"), false);
      assert.match(history.rejected.patch, /return;/);
      assert.equal(turn, 3);
    }
  });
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
      writeFileSync(path, original + "enabled = false;\n" + addedCase);
      return draft("v2", "three");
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
            writeFileSync(join(dir, path), original.replace("n=1", "n=2"));
            return draft("v2", "both");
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
