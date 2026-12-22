/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { designCriteria } from "../../_lib/design.ts";

const script = join(import.meta.dirname, "../scripts/inspect.ts");

function setup(t: TestContext, name = "checkout") {
  const dir = mkdtempSync(join(tmpdir(), "sweep-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, name);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    TMPDIR: root,
  };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_NO_REPLACE_OBJECTS",
  ])
    delete env[key];
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
      { cwd: root, env, encoding: "utf8" },
    ).trimEnd();
  const write = (path: string, text: string) =>
    writeFileSync(join(root, path), text);
  mkdirSync(root);
  git("init", "-q");
  write("chosen", "before");
  write("other", "original");
  git("add", ".");
  git("commit", "-qm", "base");
  function run(args: string[], status = 0, cwd = root, overrides = {}) {
    const index = join(root, ".git/index");
    const before = readFileSync(index);
    const entries = readdirSync(join(root, ".git"));
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      env: { ...env, ...overrides },
      encoding: "utf8",
    });
    assert.equal(result.status, status, result.stderr + result.stdout);
    assert.deepEqual(readFileSync(index), before);
    assert.deepEqual(readdirSync(join(root, ".git")), entries);
    const reply = JSON.parse(result.stdout);
    assert.equal(reply.ok, status === 0);
    return reply;
  }
  const inspect = (
    cwd = root,
  ): { path: string; index?: string; head?: string; flag?: string }[] =>
    run(["dead"], 0, cwd).excluded;
  return { root, git, write, run, inspect };
}

test("reports both rename paths, staged and unstaged edits and untracked files from a subdirectory", (t) => {
  const { root, git, write, inspect } = setup(t, "checkout\n");
  assert.deepEqual(inspect(), []);
  const name = "新\n名 -> x ";
  git("mv", "other", name);
  write("chosen", "stage");
  git("add", "chosen");
  write("chosen", "edited");
  mkdirSync(join(root, "src"));
  write("src/private", "local");
  const rows = inspect(join(root, "src"));
  assert.deepEqual(rows.map((row) => row.path).sort(), [
    "chosen",
    "other",
    "src/private",
    name,
  ]);
  assert.deepEqual(
    rows.find((row) => row.path === "chosen"),
    { path: "chosen", index: "MM", head: " M" },
  );
  assert.equal(rows.find((row) => row.path === name)?.index, "A ");
  assert.equal(rows.find((row) => row.path === "other")?.index, "D ");
  assert.equal(rows.find((row) => row.path === "src/private")?.index, "??");
});

test("reports hidden edits and unchanged flagged paths without trusting cached timestamps", (t) => {
  const { root, git, write, inspect } = setup(t);
  git("update-index", "--assume-unchanged", "chosen");
  git("update-index", "--skip-worktree", "other");
  write("chosen", "hidden");
  assert.deepEqual(inspect(), [
    { path: "chosen", head: " M", flag: "assume-unchanged" },
    { path: "other", flag: "skip-worktree" },
  ]);
  write("other", "hidden");
  assert.equal(inspect().find((row) => row.path === "other")?.head, " M");
  git("update-index", "--no-assume-unchanged", "chosen");
  git("config", "core.trustctime", "false");
  git("config", "core.checkStat", "minimal");
  const old = new Date("2001-01-01");
  write("chosen", "before");
  utimesSync(join(root, "chosen"), old, old);
  git("update-index", "--refresh");
  write("chosen", "edited");
  utimesSync(join(root, "chosen"), old, old);
  assert.equal(git("--no-optional-locks", "status", "--porcelain"), "");
  assert.equal(inspect().find((row) => row.path === "chosen")?.head, " M");
});

test("detects executable, symlink and case changes even when repository settings hide them", (t) => {
  const { root, git, write, inspect } = setup(t);
  git("config", "core.fileMode", "false");
  git("config", "core.symlinks", "false");
  git("config", "core.ignoreCase", "true");
  chmodSync(join(root, "chosen"), 0o755);
  rmSync(join(root, "other"));
  symlinkSync("chosen", join(root, "other"));
  assert.deepEqual(
    inspect().map((row) => [row.path, row.index]),
    [
      ["chosen", " M"],
      ["other", " T"],
    ],
  );
  if (existsSync(join(root, "CHOSEN")))
    renameSync(join(root, "chosen"), join(root, "CHOSEN"));
  else write("CHOSEN", "new");
  assert.deepEqual(
    inspect().find((row) => row.path === "CHOSEN"),
    { path: "CHOSEN", index: "??", head: "??" },
  );
});

test("ignores replacement commits when comparing staged edits with HEAD", (t) => {
  const { git, write, inspect } = setup(t);
  write("chosen", "private");
  git("add", "chosen");
  git(
    "replace",
    "HEAD",
    git("commit-tree", git("write-tree"), "-m", "replacement"),
  );
  assert.equal(git("--no-optional-locks", "status", "--porcelain"), "");
  assert.deepEqual(inspect(), [{ path: "chosen", index: "M ", head: " M" }]);
});

test("checks ignored submodules, hidden edits and files in a deinitialized checkout", (t) => {
  const { root, git, write, inspect, run } = setup(t);
  git(
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    "-q",
    root,
    "nested",
  );
  git("commit", "-qm", "submodule");
  git("config", "submodule.nested.ignore", "all");
  assert.deepEqual(inspect(), []);
  const trace = join(root, "../trace");
  assert.deepEqual(
    run(["tests", "chosen"], 0, root, { GIT_TRACE: trace }).files,
    ["chosen"],
  );
  assert.equal(readFileSync(trace, "utf8").match(/read-tree HEAD/g)?.length, 1);
  assert.deepEqual(run(["tests", "nested/chosen"]).files, ["nested/chosen"]);
  write("nested/chosen", "edited");
  assert.equal(inspect().find((row) => row.path === "nested")?.index, " M");
  git("-C", "nested", "update-index", "--assume-unchanged", "chosen");
  assert.equal(inspect().find((row) => row.path === "nested")?.head, " M");
  git("submodule", "deinit", "-f", "--", "nested");
  write(".git/info/exclude", "nested/ignored\n");
  write("nested/ignored", "ignored");
  assert.deepEqual(inspect(), []);
  write("nested/unlisted", "local");
  assert.equal(inspect().find((row) => row.path === "nested")?.head, " M");
});

test("rejects Git overrides and former commands without inspecting or changing the checkout", (t) => {
  const { run, root } = setup(t);
  const trace = join(root, "../rejected.trace");
  const env = { GIT_TRACE: trace };
  assert.deepEqual(run(["dead"], 0, root, env).files.sort(), [
    "chosen",
    "other",
  ]);
  assert.ok(readFileSync(trace, "utf8").length > 0);
  writeFileSync(trace, "");
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
  ]) {
    const reply = run(["dead"], 1, root, { ...env, [key]: root });
    assert.equal(reply.reason, "inspect-failed");
    assert.ok(reply.detail.includes(key), reply.detail);
  }
  for (const command of ["start", "check", "tree", "publish"]) {
    const reply = run([command], 2, root, env);
    assert.match(reply.usage, /inspect[.]ts/);
  }
  assert.equal(readFileSync(trace, "utf8"), "");
});

test("selects clean files in the requested scope and reports only relevant exclusions", (t) => {
  const { root, git, write, run } = setup(t);
  mkdirSync(join(root, "src"));
  write("src/a\nb", "tracked");
  write("src/hidden", "tracked");
  write("src2", "outside");
  symlinkSync("../other", join(root, "src/link"));
  git("add", ".");
  git("commit", "-qm", "sources");
  git("update-index", "--skip-worktree", "src/hidden");
  write("src/private", "local");
  write("chosen", "changed");
  const read = (...args: string[]) =>
    run(["tests", ...args], 0, join(root, "src"));
  const scoped = read(".");
  assert.deepEqual(scoped.files, ["src/a\nb"]);
  assert.deepEqual(
    scoped.excluded.map((row: { path: string }) => row.path).sort(),
    ["src/hidden", "src/link", "src/private"],
  );
  assert.deepEqual(read().files, ["other", "src/a\nb", "src2"]);
  assert.deepEqual(read(join(root, "other")).files, ["other"]);
  assert.deepEqual(read("../chosen").files, []);
  for (const path of ["missing", "../..", ""])
    run(["tests", path], 1, join(root, "src"));
});

test("a path matching a second lens requires explicit disambiguation", (t) => {
  const { run, git, write } = setup(t);
  write("tests", "fixture");
  git("add", "tests");
  git("commit", "-qm", "path matching a lens");
  const conflict = run(["dead", "tests"], 2);
  assert.equal(conflict.path_hint, "./tests");
  assert.deepEqual(run(["dead", conflict.path_hint]).files, ["tests"]);
  assert.equal(run([], 2).path_hint, undefined);
});

test("offers all lenses on invalid input and returns just the selected instruction", (t) => {
  const { run } = setup(t);
  for (const args of [
    [],
    ["unknown"],
    ["constructor"],
    ["dead", "async"],
    ["tests", ".", "other"],
  ]) {
    assert.deepEqual(Object.keys(run(args, 2).lenses), [
      ...Object.keys(designCriteria),
      "instructions",
      "simplify",
    ]);
  }
  for (const [lens, criteria] of Object.entries(designCriteria)) {
    const result = run([lens, "chosen"]);
    assert.equal(result.lens, lens);
    assert.deepEqual(result.files, ["chosen"]);
    assert.deepEqual(result.excluded, []);
    assert.equal(
      result.instruction,
      [criteria.principle, criteria.condition, criteria.evidence].join(" "),
    );
    assert.equal(result.lenses, undefined);
  }
});

test("one custom focus uses the same scope and exclusions as a preset", (t) => {
  const { run, write } = setup(t);
  write("other", "edited");
  const focus = "  公開 API の複雑さ  ";
  const result = run(["--focus", focus]);
  assert.equal(result.lens, "custom");
  assert.equal(result.instruction, focus);
  assert.deepEqual(result.files, ["chosen"]);
  assert.deepEqual(result.excluded, run(["modules"]).excluded);
  assert.deepEqual(run(["--focus", focus, "other"]).files, []);
  for (const args of [
    [],
    ["  "],
    [focus, "dead"],
    [focus, "--focus", "別の観点"],
  ]) {
    assert.ok(run(["--focus", ...args], 2).lenses);
  }
});

test("sweep stops at the report and hands only selected findings to scoping", () => {
  const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  for (const term of [
    "scripts/inspect.ts",
    "excluded",
    "file:line",
    "unexamined",
    "Japanese",
    "/scoping",
  ]) {
    assert.ok(doc.includes(term), term);
  }
  assert.match(doc, /only the findings the user selects/);
  assert.doesNotMatch(
    doc,
    /frequency × severity|publish\.ts|git (?:commit|push)|gh pr/i,
  );
});

test("instructions measures only clean documents in scope using filesystem bytes", (t) => {
  const { root, git, write, run } = setup(t);
  mkdirSync(join(root, "app/.cursor/rules"), { recursive: true });
  mkdirSync(join(root, "app/skills/x"), { recursive: true });
  write("AGENTS.md", "outside");
  write("app/AGENTS.md", "日本語\n");
  write("app/.cursor/rules/x.mdc", "abc");
  write("app/.cursorrules", "old");
  write("app/skills/x/SKILL.md", "実行");
  write("app/spec.md", "");
  write("app/edited.md", "old");
  write("app/code.ts", "export {}");
  symlinkSync("../AGENTS.md", join(root, "app/link.md"));
  git("add", ".");
  git("commit", "-qm", "fixture");
  write("app/edited.md", "pending");
  write("app/local.md", "local");
  const before = git("status", "--porcelain");
  const result = run(["instructions", "."], 0, join(root, "app"));
  assert.deepEqual(result.documents, [
    { path: "app/.cursor/rules/x.mdc", bytes: 3 },
    { path: "app/.cursorrules", bytes: 3 },
    { path: "app/AGENTS.md", bytes: 10 },
    { path: "app/skills/x/SKILL.md", bytes: 6 },
    { path: "app/spec.md", bytes: 0 },
  ]);
  assert.ok(result.files.includes("app/code.ts"));
  assert.equal(result.modules, undefined);
  assert.equal(git("status", "--porcelain"), before);
  assert.equal(run(["dead"]).documents, undefined);
});

test("simplify reports TypeScript module boundaries without executing sources or hiding parse failures", (t) => {
  const { git, write, run } = setup(t);
  write(
    "api.ts",
    'import {view} from "./view"; export const render = view; throw Error("never execute")',
  );
  write("bad.mts", "export const value = ;");
  write("view.tsx", "export const view = <div/>");
  write("empty.cts", "");
  write("pending.ts", "export const x = 1");
  git("add", ".");
  git("commit", "-qm", "fixture");
  write("pending.ts", "export const x = 2");
  const result = run(["simplify"]);
  assert.deepEqual(result.modules, [
    { path: "api.ts", imports: ["./view"], exports: ["render"] },
    { path: "bad.mts", error: "parse-failed" },
    { path: "empty.cts", imports: [], exports: [] },
    { path: "view.tsx", imports: [], exports: ["view"] },
  ]);
  assert.equal(result.documents, undefined);
  assert.equal(run(["--focus", "simplify"]).modules, undefined);
  assert.deepEqual(
    run(["simplify", "api.ts"]).modules,
    result.modules.slice(0, 1),
  );
});
