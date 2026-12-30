import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  rmSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { stageTimingOf } from "../../../scripts/timing.ts";
import { gateLocation, treeHash } from "../../../../_lib/gate.ts";
import { checkTurn, passedCheckFor } from "../../../scripts/check.ts";
import {
  launchEnv,
  assertSucceeded,
  prepare,
  checkedPackage,
  commitToBase,
  fixture,
  git,
  useLaunchFixture,
  worktreeOf,
} from "../../fixtures/launcher.ts";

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
    ["bun", "run", "check:feedback"],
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
      ["bun", "run", "check:feedback"],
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
    const rein = join(import.meta.dirname, "../../../../../rein/bin/rein");
    commitToBase(f, {
      ...checkedPackage(
        `echo "base=$REIN_BASE full=$REIN_FULL"; "${rein}" affected`,
      ),
      ".rein/config.json": JSON.stringify({
        runner: "bun",
        testGlobs: ["*.test.ts"],
        base,
      }),
      ".gitignore": "node_modules/\n.rein/records/\n",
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
    const module = join(import.meta.dirname, "../../../scripts/check.ts");
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        `
      import { checkTurn } from ${JSON.stringify(module)};
      import { stageTimingOf } from "../../../scripts/timing.ts";
import { gateLocation, treeHash } from ${JSON.stringify(new URL("../../../../_lib/gate.ts", import.meta.url).pathname)};
      console.log(JSON.stringify(await checkTurn({gate:{root:process.cwd(),dir:${JSON.stringify(f.logs)}},stored:{}},treeHash(process.cwd()),["bun","run","check:feedback"])));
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

test("isolated setup overlaps development and a failed development stops setup before the isolated command", () => {
  const f = fixture();
  commitToBase(f, {
    "package.json": JSON.stringify({
      scripts: { "check:feedback": "fixture check" },
    }),
    "package-lock.json": "{}\n",
  });
  writeFileSync(
    join(f.bin, "npm"),
    `#!/bin/sh
if [ "$1" = ci ]; then
  echo "$PWD" > "$LOGS/setup"
  [ ! -f "$LOGS/install-failure" ] || exit 29
  if [ ! -f "$LOGS/retry" ]; then sleep 10; touch "$LOGS/late"; fi
  exit 0
fi
if [ "$REIN_FULL" = 1 ]; then
    [ -f "$LOGS/passed" ] || exit 31
    echo isolated >> "$LOGS/calls"
else
    for i in $(seq 1 250); do [ -s "$LOGS/setup" ] && break; sleep 0.01; done
    [ -s "$LOGS/setup" ] || exit 32
    echo development >> "$LOGS/calls"
    [ -f "$LOGS/retry" ] || exit 7
    sleep 0.2
    touch "$LOGS/passed"
fi
`,
    { mode: 0o755 },
  );
  const check = () => {
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `
    import {checkTurn} from ${JSON.stringify(new URL("../../../scripts/check.ts", import.meta.url).pathname)};
    import { treeHash } from ${JSON.stringify(new URL("../../../../_lib/gate.ts", import.meta.url).pathname)};
    const root=process.cwd();
    console.log(JSON.stringify(await checkTurn({gate:{root,dir:process.env.LOGS},stored:{}},treeHash(root),["npm","run","check:feedback"])));
    `,
      ],
      { cwd: f.repo, env: launchEnv(f), encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  const first = check();
  assert.equal(first.exit_code, 7, first.log_tail);
  assert.equal(existsSync(join(f.logs, "late")), false);
  const setup = join(f.logs, "setup");
  assert.equal(existsSync(readFileSync(setup, "utf8").trim()), false);
  rmSync(setup);
  writeFileSync(join(f.logs, "retry"), "yes");
  const second = check();
  assert.equal(second.isolated, true, second.log_tail);
  assert.equal(
    readFileSync(join(f.logs, "calls"), "utf8"),
    "development\ndevelopment\nisolated\n",
  );
  assert.equal(existsSync(readFileSync(setup, "utf8").trim()), false);
  rmSync(setup);
  writeFileSync(join(f.logs, "install-failure"), "yes");
  const failed = check();
  assert.equal(failed.development.outcome, "passed");
  assert.equal(failed.exit_code, 29);
  assert.equal(failed.isolated, false);
  const history = stageTimingOf(f.logs).stage_timing.history;
  assert.deepEqual(
    history
      .filter((row) => row.stage === "isolated-prepare")
      .map((row) => row.status),
    ["failed", "passed", "failed"],
  );
  assert.equal(
    history.filter((row) => row.stage === "isolated-check").length,
    1,
  );
});

test("final check failure and retry remain separate while a committed success adds no execution", () => {
  const f = fixture();
  commitToBase(f, {
    "package.json": JSON.stringify({
      scripts: { "check:feedback": "fixture check" },
    }),
    ".gitignore": "package-lock.json\n",
  });
  writeFileSync(
    join(f.bin, "npm"),
    `#!/bin/sh
[ "$1" = ci ] && exit 0
sleep 0.2
if [ ! -f "$LOGS/failed-check" ]; then
  touch "$LOGS/failed-check"
  exit 7
fi
exit 0
`,
    { mode: 0o755 },
  );
  assertSucceeded(prepare(f));
  const root = worktreeOf(f);
  writeFileSync(join(root, "package-lock.json"), "{}\n");
  const module = new URL("../../../scripts/check.ts", import.meta.url).pathname;
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      `
import { checkTurn, checkForTree } from ${JSON.stringify(module)};
import { treeHash } from ${JSON.stringify(new URL("../../../../_lib/gate.ts", import.meta.url).pathname)};
const root = process.argv[1];
const check = (stored, committed = false) => {
  const input = {gate:{root,dir:process.argv[2]},stored,launch:{}};
  const tree = treeHash(root);
  const command = checkForTree(input,tree,"final",committed);
  return Array.isArray(command) ? checkTurn(input,tree,command) : command;
};
const first = await check({});
const second = await check({ checks: [first] });
const stored = { checks: [first, second] };
const cached = await check(stored, true);
require("node:fs").unlinkSync(root+"/package-lock.json");
const missing = await check(stored);
console.log(JSON.stringify([first, second, cached, missing]));
`,
      root,
      gateLocation(root)!.dir,
    ],
    { env: launchEnv(f), encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  const [first, second, cached, missing] = JSON.parse(child.stdout);
  assert.equal(first.exit_code, 7);
  assert.equal(first.outcome, "failed");
  assert.equal(second.exit_code, 0);
  assert.equal(second.outcome, "passed");
  assert.equal(cached, null);
  assert.equal(missing?.reason, "check-unverified");
  const timing = stageTimingOf(gateLocation(root)!.dir).stage_timing;
  const checks = timing.history.filter(
    (row) => row.stage !== "isolated-prepare",
  );
  assert.deepEqual(
    checks.map((row) => [row.stage, row.status]),
    [
      ["final-check", "failed"],
      ["development-check", "failed"],
      ["final-check", "passed"],
      ["development-check", "passed"],
      ["isolated-check", "passed"],
    ],
  );
  const setups = timing.history.filter(
    (row) => row.stage === "isolated-prepare",
  );
  assert.equal(setups.length, 2);
  assert.equal(setups[1].status, "passed");
  for (const { stage, duration_ms } of checks)
    assert.ok(duration_ms !== null && duration_ms >= 180, stage);
});

test("a broken checkout dependency fails locally even when a clean installation passes", async () => {
  const f = fixture();
  const files = checkedPackage(`bun -e 'require("control")'`);
  const manifest = JSON.parse(files["package.json"]);
  manifest.scripts["check:development"] = `bun -e 'require("control")'`;
  commitToBase(f, {
    ...files,
    "package.json": JSON.stringify(manifest),
    "control/index.js": "module.exports = 1;",
    ".gitignore": "node_modules/\n",
  });
  const local = join(f.repo, "node_modules/control");
  mkdirSync(local, { recursive: true });
  writeFileSync(
    join(local, "index.js"),
    'throw Error("broken checkout dependency")',
  );
  const tree = treeHash(f.repo);
  assert.ok(tree);
  const run = () =>
    checkTurn({ gate: { root: f.repo, dir: f.logs }, stored: {} }, tree, [
      "bun",
      "run",
      "check:feedback",
    ]);
  const failed = await run();
  assert.ok(failed);
  assert.equal(failed.script, "check:development");
  assert.match(failed.log_tail, /broken checkout dependency/);
  assert.equal(passedCheckFor(failed, tree), false);
  writeFileSync(join(local, "index.js"), "module.exports = 1;");
  assert.equal(treeHash(f.repo), tree);
  assert.equal(passedCheckFor(await run(), tree), true);
});
