import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { treeHash } from "../../../_lib/gate_record.ts";
import { checkTurn, passedCheckFor } from "../../scripts/check.ts";
import {
  checkedPackage,
  commitToBase,
  fixture,
  git,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

test("snapshot preparation failure cannot authorize a successful development check", async () => {
  const f = fixture();
  commitToBase(f, checkedPackage("echo development"));
  git(f.repo, "symbolic-ref", "HEAD", "refs/heads/unborn");
  const tree = treeHash(f.repo);
  assert.ok(tree);
  const record = await checkTurn(
    { gate: { root: f.repo, dir: f.logs }, stored: {} },
    tree,
  );
  assert.ok(record);
  assert.equal(record.development?.outcome, "passed");
  assert.ok(!("stage" in record));
  assert.equal(record.isolated, false);
  assert.equal(record.outcome, "failed");
  assert.equal(record.exit_code, null);
  assert.equal(record.log_tail, "Cannot create verification snapshot.");
  assert.equal(passedCheckFor(record, tree), false);
});

for (const dependency of ["declared", "checkout-only", "home-only"]) {
  test(`final acceptance isolates ${dependency} dependencies`, async () => {
    const f = fixture();
    const declared = dependency === "declared";
    const name = declared ? "control" : "hidden-only";
    commitToBase(f, {
      ...checkedPackage(`bun -e 'require("${name}")'`),
      "control/index.js": "module.exports = 1;",
      ".gitignore": "node_modules/\n",
    });
    const cwd =
      dependency === "checkout-only"
        ? join(f.repo, ".claude/worktrees/implement-42")
        : worktreeOf(f);
    git(f.repo, "worktree", "add", "--detach", cwd, "HEAD");
    const install = spawnSync(
      process.execPath,
      ["install", "--frozen-lockfile", "--ignore-scripts"],
      { cwd, encoding: "utf8" },
    );
    assert.equal(install.status, 0, install.stderr);
    if (!declared) {
      const modules = join(
        dependency === "checkout-only" ? f.repo : f.root,
        "node_modules",
        name,
      );
      mkdirSync(modules, { recursive: true });
      writeFileSync(join(modules, "index.js"), "module.exports = 42;");
    }
    writeFileSync(join(cwd, "change.txt"), "uncommitted");
    const tree = treeHash(cwd);
    assert.ok(tree);
    const record = await checkTurn(
      { gate: { root: cwd, dir: f.logs }, stored: {} },
      tree,
    );
    assert.ok(record);
    assert.equal(record.development?.outcome, "passed");
    assert.ok(!("stage" in record));
    if (!declared) assert.match(record.log_tail, /hidden-only/);
    assert.equal(
      record.outcome,
      declared ? "passed" : "failed",
      record.log_tail,
    );
    assert.equal(passedCheckFor(record, tree), declared);
    assert.equal(
      git(cwd, "rev-parse", "HEAD"),
      git(f.repo, "rev-parse", "HEAD"),
    );
  });
}

for (const [base, override] of [
  [undefined, undefined],
  ["main", undefined],
  ["HEAD", undefined],
  [undefined, "main"],
] as const) {
  test(`isolated Rein runs all quality tests with configured base ${base ?? "unset"} and override ${override ?? "unset"}`, () => {
    const f = fixture();
    const rein = join(import.meta.dirname, "../../../../rein/bin/rein");
    commitToBase(f, {
      ...checkedPackage(
        `echo "base=$REIN_BASE full=$REIN_FULL"; "${rein}" affected`,
      ),
      ".rein.json": JSON.stringify({
        runner: "bun",
        testGlobs: ["*.test.ts"],
        base,
      }),
      ".gitignore": "node_modules/\n.rein-records/\n",
      "first.test.ts":
        'import {test} from "bun:test"; test("first quality case", () => {});',
      "second.test.ts":
        'import {test} from "bun:test"; test("second quality case", () => {});',
    });
    writeFileSync(
      join(f.repo, "first.test.ts"),
      'import {test} from "bun:test"; test("changed quality case", () => {});',
    );
    const env = { ...process.env };
    delete env.CLAUDECODE;
    delete env.AGENT;
    delete env.REPL_ID;
    delete env.REIN_FULL;
    delete env.REIN_BASE;
    if (override) env.REIN_BASE = override;
    const module = join(import.meta.dirname, "../../scripts/check.ts");
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        `
      import { checkTurn } from ${JSON.stringify(module)};
      import { treeHash } from ${JSON.stringify(new URL("../../../_lib/gate_record.ts", import.meta.url).pathname)};
      console.log(JSON.stringify(await checkTurn({gate:{root:process.cwd(),dir:${JSON.stringify(f.logs)}},stored:{}},treeHash(process.cwd()))));
    `,
      ],
      { cwd: f.repo, env, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const check = JSON.parse(result.stdout);
    assert.equal(check.development?.outcome, "passed", check.log_tail);
    assert.match(
      check.development.log_tail,
      new RegExp(`^base=${env.REIN_BASE ?? ""} full=$`, "m"),
    );
    assert.equal(check.outcome, "passed", check.log_tail);
    assert.match(check.log_tail, /changed quality case/);
    assert.match(check.log_tail, /second quality case/);
    assert.match(check.log_tail, /^base=HEAD full=1$/m);
  });
}
