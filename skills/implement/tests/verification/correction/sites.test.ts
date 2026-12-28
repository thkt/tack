import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../../../scripts/launch-state.ts";
import { junitReport } from "../../../scripts/proof.ts";
import { rangesOf } from "../../../scripts/verification/correction-sites.ts";
import {
  deferredInventory,
  verify,
} from "../../../scripts/verification/verify.ts";
import {
  editId,
  git,
  fixture,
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
} from "../_replies.ts";
import { verificationRetryWorktree, numbersPath } from "../_verification.ts";

useLaunchFixture();

const compare = (cwd: string, input: string) =>
  spawnSync(
    "bun",
    [join(import.meta.dirname, "../../../scripts/verification/verify.ts")],
    { cwd, input, encoding: "utf8" },
  );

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
        async (dir) => {
          const write = () =>
            writeFileSync(join(dir, path), header + cases.join(""));
          if (++turn === 1) {
            write();
            return verified;
          }
          if (turn === 2) {
            const report = (site: { id: string } | { source: string }) =>
              comparison("c", {
                ...finding("test", "example", [path]),
                targets: [{ path, name: "例 1", ...site }],
              }).reply;
            const reply = report({ source: line });
            if (mode === "correct") {
              for (const id of ["unknown", editId(path, original, line)]) {
                const bad = compare(dir, report({ id }).result);
                assert.equal(bad.status, 1);
                assert.match(
                  bad.stdout,
                  /repeated.test.ts.*例 1.*(unknown|mismatch)/i,
                );
              }
              assert.equal(compare(dir, reply.result).status, 0);
            }
            if (mode === "correct" && count === 3) {
              const changed = original + "void 342343;\n";
              writeFileSync(join(dir, path), changed);
              const rejected = compare(dir, reply.result);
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
            if (mode === "stale")
              return report({ id: editId(path, original + "\n", line) });
            if (mode === "wrong case")
              return report({ id: editId(path, original, line) });
            return reply;
          }
          if (turn === 4) {
            assert.equal(
              readFileSync(join(dir, path), "utf8"),
              header + cases.join(""),
            );
            return rechecked("again").reply;
          }
          const replacement =
            line === rolesLine
              ? line.replace("roles()", "roles().slice()")
              : line.replace("simpler", '"ok"');
          cases[index] = cases[index].replace(line, replacement);
          if (mode === "delete neighbor")
            cases[1] = cases[1].replace(neighbor, "");
          if (mode === "append") cases.push("void 0;\n");
          if (mode !== "correct") write();
          return draft("v2", "fixed", [], {
            [path]: {
              replace: [replacement],
            },
          });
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
        assert.match(
          String(problem?.detail),
          /Invalid correction scope: do not edit the checkout/,
        );
        const history = (
          launchRecord(worktree).verification as {
            history: {
              original: { patch: string };
              failure: { rejected: { patch: string } };
            };
          }
        ).history;
        assert.ok(history.original.patch.includes(original.split("\n")[3]));
        assert.ok(history.failure.rejected.patch.includes(cases[index].trim()));
      }
    });
  }
}

async function checkCorrection(
  path: string,
  original: string,
  replace: string[],
  objection: object,
  expected: string,
  invalid?: string,
  missing?: RegExp,
) {
  const worktree = verificationRetryWorktree();
  const roles: string[] = [];
  const result = await verify(
    preparedAt(worktree)!,
    ISSUE_REPLY.body,
    async (dir, _prompt, role) => {
      roles.push(role);
      const file = join(dir, path);
      if (role === "draft") {
        writeFileSync(file, original);
        return verified;
      }
      if (role === "recheck") return rechecked("again").reply;
      if (role === "comparison") {
        const reply = comparison("c", objection).reply;
        const run = compare(dir, reply.result);
        assert.equal(run.status, invalid ? 1 : 0, run.stdout);
        if (invalid) assert.ok(run.stdout.includes(invalid), run.stdout);
        return reply;
      }
      assert.equal(role, "correction");
      return draft("v2", expected, [], { [path]: { replace } });
    },
  );
  if (missing) assert.match(String(result?.detail), missing);
  const expectedRoles = ["draft", "comparison"];
  if (!invalid) expectedRoles.push("correction");
  if (!invalid && !missing) expectedRoles.push("recheck");
  assert.deepEqual(roles, expectedRoles);
  return { result, worktree };
}

for (const mode of ["shared", "disabled", "duplicate", "overlap"]) {
  test("dynamic cases share one correction site: " + mode, async () => {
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
    const disabled = mode === "disabled";
    const { result } = await checkCorrection(
      path,
      original,
      [disabled ? "const threshold = 3;" : "const threshold = 2;"],
      { ...finding("test", "both", [path]), targets },
      "updated threshold",
      mode === "duplicate" || mode === "overlap" ? mode : undefined,
      disabled ? /Missing replacement: .*item 2/ : undefined,
    );
    if (mode === "shared") assert.equal(result, null);
    else {
      assert.ok(
        result?.detail.includes(mode === "disabled" ? "item 2" : mode),
        result?.detail,
      );
    }
  });
}

const oneCase = 'test("one",()=>{expect(1).toBe(2);});';
const one = { path: numbersPath, name: "one" };
const renameOne = {
  ...one,
  id: editId(numbersPath, oneCase, '"one"'),
  replacement: { name: "二番目" },
};
const fixOne = {
  ...one,
  id: editId(numbersPath, oneCase, "expect(1).toBe(2)"),
};

for (const [mode, targets] of [
  ["expression first", [fixOne, renameOne]],
  ["title first", [renameOne, fixOne]],
  ["conflict", [renameOne, { ...renameOne, replacement: { name: "three" } }]],
] as const) {
  test("combined correction " + mode, async () => {
    const objection = {
      ...finding("test", "fix and rename", [numbersPath]),
      targets,
    };
    const { result, worktree } = await checkCorrection(
      numbersPath,
      oneCase,
      ['"二番目"', "expect(1).toBe(1)"],
      objection,
      "renamed and fixed",
      mode === "conflict" ? "conflicting destinations" : undefined,
    );
    if (mode === "conflict") {
      assert.match(String(result?.detail), /conflicting destinations/);
      return;
    }
    assert.equal(result, null);
    const { history } = launchRecord(worktree).verification as {
      history: unknown;
    };
    const renamed = { name: "二番目", failed: false, skipped: false };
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
      ["二番目"],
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

test("comparison checks each literal file against its own correction site", () => {
  const { repo } = fixture();
  const paths = ["one.test.ts", "[two].test.ts", "a\n演算: x.test.ts"];
  const targets = paths.map((path, i) => {
    const line = "const n = " + i + ";";
    const source = line + '\ntest("value",()=>expect(n).toBe(1));\n';
    writeFileSync(join(repo, path), source);
    return { path, name: "value", id: editId(path, source, line) };
  });
  git(repo, "add", "--", ...paths);
  writeFileSync(
    join(repo, ".git", "comparison.json"),
    JSON.stringify({ tree: git(repo, "write-tree").trim(), concerns: [] }),
  );
  const run = () =>
    compare(
      repo,
      comparison("c", { ...finding("test", "value", paths), targets }).reply
        .result,
    );
  const ok = run();
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const missing = "missing.test.ts";
  paths.push(missing);
  const mismatch = run();
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stdout, /Missing or mismatched targets/);
  targets.push({ ...targets[0], path: missing });
  const absent = run();
  assert.equal(absent.status, 1);
  assert.match(absent.stdout, /Unknown target path: missing\.test\.ts/);
  paths.pop();
  targets.pop();
  targets[1].id = targets[0].id;
  const bad = run();
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /\[two\]\.test\.ts.*unknown/);
});

test("case selection requires a unique assertion and never includes a neighbor", () => {
  const path = numbersPath;
  const source =
    'test("a",()=>{expect(1).toBe(2);expect(2).toBe(3);});test("b",()=>expect(1).toBe(2));';
  const resolve = (name: string, fragment?: string) =>
    rangesOf(path, source, [{ path, name, source: fragment }]);
  assert.equal(typeof resolve("a"), "string");
  assert.equal(typeof resolve("other"), "string");
  assert.equal(typeof resolve("b", "expect(2).toBe(3)"), "string");
  for (const selected of [resolve("a", "expect(1).toBe(2)"), resolve("b")]) {
    assert.ok(Array.isArray(selected));
    assert.deepEqual(
      selected.map((s) => s.text),
      ["expect(1).toBe(2)"],
    );
  }
});
