/// <reference types="node" />
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import { junitReport } from "../scripts/proof.ts";
import { rangesOf } from "../scripts/correction-sites.ts";
import { deferredInventory, verify } from "../scripts/verification.ts";
import {
  editId,
  fixture,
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
} from "./_verification-replies.ts";
import { verificationRetryWorktree, numbersPath } from "./_verification.ts";

useLaunchFixture();

const dispatchLine = "const prompt = dispatch(f, simpler);";
const rolesLine =
  'assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);';
const neighbor = "assert.ok(!prompt.includes(improvement.action));";

for (const [line, count] of [
  [dispatchLine, 3],
  [rolesLine, 7],
] as const) {
  for (const mode of [
    "correct",
    "swap",
    "delete neighbor",
    "append",
    "stale",
    "wrong case",
  ]) {
    test("fixed correction sites " + count + " " + mode, async () => {
      const worktree = verificationRetryWorktree();
      const path = "repeated.test.ts";
      const header = `import {test} from "bun:test";
import assert from "node:assert/strict";
const f={}, simpler="wrong", improvement={action:"bad"}, dispatch=(_,x)=>x;
const roles=()=>["verify","compare","verify","compare"];
`;
      const cases = Array.from(
        { length: count },
        (_, i) =>
          `test("例 ${i}",()=>{ ${line === rolesLine ? 'const prompt="ok"; ' : ""}${line} ${neighbor} });\n`,
      );
      const index = mode === "swap" ? 0 : 1;
      const original = header + cases.join("");
      let turn = 0;
      const problem = await verify(
        preparedAt(worktree)!,
        ISSUE_REPLY.body,
        async (dir, prompt) => {
          const write = () =>
            writeFileSync(join(dir, path), header + cases.join(""));
          if (++turn === 1) {
            write();
            return verified;
          }
          const { check } = JSON.parse(prompt.split("\n").at(-1)!);
          if (turn === 2) {
            const run = (...args: string[]) =>
              spawnSync("bun", [check, ...args], {
                cwd: dir,
                encoding: "utf8",
              });
            const list = run("sites", path);
            assert.equal(list.status, 0, list.stderr);
            const sites = JSON.parse(list.stdout).filter(
              (s: { text: string }) => s.text === line,
            );
            assert.equal(sites.length, count);
            const report = (id: string) =>
              comparison("c", {
                ...finding("test", "example", [path]),
                targets: [{ path, name: "例 1", id }],
              }).reply;
            for (const id of ["unknown", sites[0].id]) {
              const bad = run("compare", report(id).result);
              assert.equal(bad.status, 1);
              assert.match(
                bad.stdout,
                /repeated.test.ts.*例 1.*(unknown|mismatch)/i,
              );
            }
            const reply = report(sites[1].id);
            assert.equal(run("compare", reply.result).status, 0);
            if (mode === "correct" && count === 3) {
              const changed = original + "void 342343;\n";
              writeFileSync(join(dir, path), changed);
              const rejected = run("compare", reply.result);
              assert.equal(rejected.status, 1);
              assert.match(rejected.stdout, /edited tests/);
              const hash = spawnSync("git", ["hash-object", path], {
                cwd: dir,
                encoding: "utf8",
              });
              assert.equal(hash.status, 0);
              assert.equal(
                spawnSync("git", ["cat-file", "-e", hash.stdout.trim()], {
                  cwd: dir,
                }).status,
                1,
              );
              writeFileSync(join(dir, path), original);
            }
            return mode === "stale"
              ? report(editId(path, original + "\n", line))
              : mode === "wrong case"
                ? report(sites[0].id)
                : reply;
          }
          if (turn === 4) return rechecked("again").reply;
          cases[index] = cases[index].replace(
            line,
            line === rolesLine
              ? line.replace("roles()", "roles().slice()")
              : line.replace("simpler", '"ok"'),
          );
          if (mode === "delete neighbor")
            cases[1] = cases[1].replace(neighbor, "");
          if (mode === "append") cases.push("void 0;\n");
          write();
          return draft("v2", "fixed");
        },
      );
      if (mode === "correct") {
        assert.equal(problem, null);
        assert.equal(turn, 4);
      } else if (mode === "stale" || mode === "wrong case") {
        assert.equal(turn, 2);
        assert.match(String(problem?.detail), /target/i);
      } else {
        assert.equal(turn, 3);
        assert.match(String(problem?.detail), /Invalid correction scope/);
        const history = (
          launchRecord(worktree).verification as {
            history: {
              original: { patch: string };
              rejected: { patch: string };
            };
          }
        ).history;
        assert.ok(history.original.patch.includes(original.split("\n")[3]));
        assert.ok(history.rejected.patch.includes(cases[index].trim()));
      }
    });
  }
}

for (const mode of ["shared", "disabled", "duplicate", "overlap"]) {
  test("dynamic cases share one correction site: " + mode, async () => {
    const worktree = verificationRetryWorktree();
    const path = "loop.test.ts";
    const original = `import {test,expect} from "bun:test";
const threshold = 1;
for (const n of [1,2]) test("item " + n, () => {
  if (threshold === 3 && n === 2) return;
  expect(threshold).toBeGreaterThan(0);
});
`;
    const first = {
      path,
      name: "item 1",
      id: editId(path, original, "const threshold = 1;"),
    };
    const second = { ...first, name: "item 2" };
    const targets = [
      first,
      mode === "duplicate"
        ? first
        : mode === "overlap"
          ? { ...second, id: editId(path, original, "threshold = 1") }
          : second,
    ];
    let turn = 0;
    const result = await verify(
      preparedAt(worktree)!,
      ISSUE_REPLY.body,
      async (dir, prompt) => {
        if (++turn === 1) {
          writeFileSync(join(dir, path), original);
          return verified;
        }
        const { check } = JSON.parse(prompt.split("\n").at(-1)!);
        if (turn === 2) {
          const reply = comparison("c", {
            ...finding("test", "both", [path]),
            targets,
          }).reply;
          const preflight = spawnSync("bun", [check, "compare"], {
            cwd: dir,
            input: reply.result,
            encoding: "utf8",
          });
          if (mode === "duplicate" || mode === "overlap") {
            assert.equal(preflight.status, 1);
            assert.ok(preflight.stdout.includes(mode));
          } else assert.equal(preflight.status, 0, preflight.stdout);
          return reply;
        }
        if (turn === 4) return rechecked("again").reply;
        writeFileSync(
          join(dir, path),
          original.replace("= 1;", mode === "disabled" ? "= 3;" : "= 2;"),
        );
        if (mode === "disabled") {
          const preflight = spawnSync("bun", [check], {
            cwd: dir,
            encoding: "utf8",
          });
          assert.equal(preflight.status, 1);
          assert.match(preflight.stdout, /Missing replacement: .*item 2/);
        }
        return draft("v2", "updated threshold");
      },
    );
    if (mode === "shared") {
      assert.equal(result, null);
      assert.equal(turn, 4);
    } else {
      assert.equal(turn, mode === "disabled" ? 3 : 2);
      assert.ok(
        result?.detail.includes(mode === "disabled" ? "item 2" : mode),
        result?.detail,
      );
    }
  });
}

const oneCase = 'test("one",()=>{expect(1).toBe(2);});';
const renamedCase = 'test("two",()=>{expect(1).toBe(1);});';
const one = { path: numbersPath, name: "one" };
const renameOne = {
  ...one,
  id: editId(numbersPath, oneCase, '"one"'),
  replacement: { name: "two" },
};
const fixOne = {
  ...one,
  id: editId(numbersPath, oneCase, "expect(1).toBe(2)"),
};

for (const mode of ["expression first", "title first", "conflict"]) {
  test("combined correction " + mode, async () => {
    const worktree = verificationRetryWorktree();
    const targets =
      mode === "conflict"
        ? [renameOne, { ...renameOne, replacement: { name: "three" } }]
        : mode === "title first"
          ? [renameOne, fixOne]
          : [fixOne, renameOne];
    const objection = {
      ...finding("test", "fix and rename", [numbersPath]),
      targets,
    };
    let turn = 0;
    const result = await verify(
      preparedAt(worktree)!,
      ISSUE_REPLY.body,
      async (dir, prompt) => {
        if (++turn === 1) {
          writeFileSync(join(dir, numbersPath), oneCase);
          return verified;
        }
        if (turn === 2) {
          const reply = comparison("c", objection).reply;
          const { check } = JSON.parse(prompt.split("\n").at(-1)!);
          const checkResult = spawnSync("bun", [check, "compare"], {
            cwd: dir,
            input: reply.result,
            encoding: "utf8",
          });
          if (mode === "conflict") {
            assert.equal(checkResult.status, 1);
            assert.match(checkResult.stdout, /conflicting destinations/);
          } else assert.equal(checkResult.status, 0, checkResult.stdout);
          return reply;
        }
        if (turn === 4) return rechecked("again").reply;
        writeFileSync(join(dir, numbersPath), renamedCase);
        return draft("v2", "renamed and fixed");
      },
    );
    if (mode === "conflict") {
      assert.equal(turn, 2);
      assert.match(String(result?.detail), /conflicting destinations/);
      return;
    }
    assert.equal(result, null);
    assert.equal(turn, 4);
    const { history } = launchRecord(worktree).verification as {
      history: unknown;
    };
    const renamed = { name: "two", failed: false, skipped: false };
    assert.match(
      String(
        deferredInventory(history, [{ path: numbersPath, cases: [renamed] }])
          .issue,
      ),
      /Missing replacement/,
    );
    const inventory = deferredInventory(history, [
      { path: numbersPath, cases: [{ ...renamed, assertions: "1" }] },
    ]);
    assert.equal(inventory.issue, undefined);
    assert.deepEqual(
      inventory.changes.map((change) => change.destination?.name),
      ["two"],
    );
  });
}

test("escaped correction identities match Bun names and reject other cases", () => {
  const suite = 'suite "quoted"';
  const name = 'says "hi"';
  const original = `import { describe, test, expect } from "bun:test";
  describe(${JSON.stringify(suite)},()=>{
    test(${JSON.stringify(name)},()=>expect(1).toBe(1));
    test('it\\'s \\x41\\u{1F600} ' + 2,()=>expect(2).toBe(2));
  });
  describe(${JSON.stringify(suite)} + 3,()=>test("other",()=>expect(3).toBe(3)));
  test("octal \\101\\8\\9",()=>expect(4).toBe(4));
  describe(/* 説明 */ "group",()=>{
    test(/* 😀 */ "commented" /* label */,()=>expect(5).toBe(5));
    test("item " // prefix
      + 6,()=>expect(6).toBe(6));
  });`;
  const { repo } = fixture();
  writeFileSync(join(repo, numbersPath), original);
  const run = spawnSync(
    "bun",
    ["test", numbersPath, "--reporter=junit", "--reporter-outfile=cases.xml"],
    { cwd: repo, encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  const cases = junitReport(
    readFileSync(join(repo, "cases.xml"), "utf8"),
    numbersPath,
  ).cases;
  assert.deepEqual(
    cases.map((item) => [item.suite, item.name]),
    [
      [suite, name],
      [suite, "it's A😀 2"],
      [suite + 3, "other"],
      ["", "octal A89"],
      ["group", "commented"],
      ["group", "item 6"],
    ],
  );
  const targets = cases.map(({ suite, name }, index) => ({
    path: numbersPath,
    suite,
    name,
    id: editId(
      numbersPath,
      original,
      `expect(${index + 1}).toBe(${index + 1})`,
    ),
  }));
  const [first, second, third] = targets;
  const ranges = rangesOf(numbersPath, original, targets);
  assert.ok(
    Array.isArray(ranges) && ranges.length === targets.length,
    JSON.stringify(ranges),
  );
  for (const target of [
    { ...first, suite: "other" },
    { ...first, name: second.name },
    { ...second, name },
    { ...third, suite: "other" },
    { ...targets[4], name: "other" },
    { ...targets[4], suite: "other" },
    { ...targets[5], name: "other" },
  ]) {
    assert.match(
      JSON.stringify(rangesOf(numbersPath, original, [target])),
      /case or operation mismatch/,
    );
  }
});
