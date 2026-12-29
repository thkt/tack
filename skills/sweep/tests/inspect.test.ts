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

const script = join(import.meta.dirname, "../scripts/inspect.ts");

const gitOverrides = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
];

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
  for (const key of [...gitOverrides, "GIT_NO_REPLACE_OBJECTS"])
    delete env[key];
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
      { cwd: root, env, encoding: "utf8" },
    ).trimEnd();
  const write = (path: string, text: string) =>
    writeFileSync(join(root, path), text);
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "fixture");
  };
  mkdirSync(root);
  git("init", "-q");
  write("chosen", "before");
  write("other", "original");
  commit();
  const gitDir = join(root, ".git");
  const gitState = () => ({
    index: readFileSync(join(gitDir, "index")),
    entries: readdirSync(gitDir),
  });
  function run(args: string[], status = 0, cwd = root, overrides = {}) {
    const before = gitState();
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      env: { ...env, ...overrides },
      encoding: "utf8",
    });
    assert.equal(result.status, status, result.stderr + result.stdout);
    assert.deepEqual(gitState(), before);
    const reply = JSON.parse(result.stdout);
    assert.equal(reply.ok, status === 0);
    if (status === 1) assert.equal(reply.reason, "inspect-failed");
    if (status === 2) assert.match(reply.usage, /inspect\.ts/);
    return reply;
  }
  const inspect = (
    cwd = root,
  ): { path: string; index?: string; head?: string; flag?: string }[] =>
    run(["dead"], 0, cwd).excluded;
  return { root, git, write, commit, run, inspect };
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
  assert.equal(rows.length, 4);
  assert.deepEqual(
    new Set(rows),
    new Set([
      { path: "chosen", index: "MM", head: " M" },
      { path: "other", index: "D ", head: " D" },
      { path: name, index: "A ", head: "??" },
      { path: "src/private", index: "??", head: "??" },
    ]),
  );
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
  const all = () => run(["tests", "--submodules"]);
  const config = join(
    git("-C", "nested", "rev-parse", "--absolute-git-dir"),
    "config",
  );
  const saved = readFileSync(config);
  try {
    writeFileSync(config, "[broken");
    assert.deepEqual(run(["tests", "chosen"]).files, ["chosen"]);
    assert.deepEqual(inspect(), [{ path: "nested", flag: "submodule" }]);
    assert.match(run(["tests", "nested"], 1).detail, /nested\/config/);
  } finally {
    writeFileSync(config, saved);
  }
  const included = all();
  assert.deepEqual(included.excluded, []);
  assert.ok(included.files.includes("nested/chosen"));
  assert.deepEqual(run(["tests", "nested/chosen"]).files, ["nested/chosen"]);
  write("nested/chosen", "edited");
  assert.deepEqual(all().excluded, [
    { path: "nested", index: " M", head: " M" },
  ]);
  git("-C", "nested", "update-index", "--assume-unchanged", "chosen");
  const hidden = all();
  assert.ok(!hidden.files.includes("nested/chosen"));
  assert.deepEqual(
    hidden.excluded.find((row: { path: string }) => row.path === "nested"),
    { path: "nested", head: " M" },
  );
  git("submodule", "deinit", "-f", "--", "nested");
  write(".git/info/exclude", "nested/ignored\n");
  write("nested/ignored", "ignored");
  assert.deepEqual(all().excluded, [{ path: "nested", flag: "uninitialized" }]);
  write("nested/unlisted", "local");
  assert.deepEqual(all().excluded, [
    { path: "nested", flag: "uninitialized", head: " M" },
  ]);
});

test("rejects Git overrides and former commands without inspecting or changing the checkout", (t) => {
  const { run, root } = setup(t);
  const trace = join(root, "../rejected.trace");
  const env = { GIT_TRACE2_EVENT: trace };
  assert.deepEqual(run(["dead"], 0, root, env).files.sort(), [
    "chosen",
    "other",
  ]);
  assert.ok(readFileSync(trace, "utf8").length > 0);
  writeFileSync(trace, "");
  for (const key of gitOverrides) {
    const reply = run(["dead"], 1, root, { ...env, [key]: root });
    assert.equal(reply.detail, `Error: git-override ${key}`);
  }
  for (const command of ["start", "check", "tree", "publish"])
    run([command], 2, root, env);
  assert.equal(readFileSync(trace, "utf8"), "");
});

test("selects clean files in the requested scope and reports only relevant exclusions", (t) => {
  const { root, git, write, commit, run } = setup(t);
  const src = join(root, "src");
  mkdirSync(src);
  write("src/a\nb", "tracked");
  write("src/hidden", "tracked");
  write("src2", "outside");
  symlinkSync("../other", join(root, "src/link"));
  commit();
  git("update-index", "--skip-worktree", "src/hidden");
  write("src/private", "local");
  write("chosen", "changed");
  const read = (...args: string[]) => run(["tests", ...args], 0, src);
  const scoped = read(".");
  assert.equal(scoped.scope, "src");
  assert.equal(scoped.commit, git("rev-parse", "HEAD"));
  assert.deepEqual(scoped.files, ["src/a\nb"]);
  assert.deepEqual(
    scoped.excluded.map((row: { path: string }) => row.path).sort(),
    ["src/hidden", "src/link", "src/private"],
  );
  assert.deepEqual(read().files, ["other", "src/a\nb", "src2"]);
  assert.deepEqual(read(join(root, "other")).files, ["other"]);
  assert.deepEqual(read("../chosen").files, []);
  assert.deepEqual(read("link/child").excluded, [
    { path: "src/link", flag: "symlink" },
  ]);
  assert.deepEqual(read("hidden").excluded, [
    { path: "src/hidden", flag: "skip-worktree" },
  ]);
  assert.equal(
    run(["tests", "missing"], 1, src).detail,
    "Error: no-matching-paths",
  );
  for (const path of ["../..", ""])
    assert.equal(run(["tests", path], 1, src).detail, "Error: invalid-scope");
  renameSync(src, join(root, "moved"));
  symlinkSync("moved", src);
  const replaced = run(["tests", "src/a\nb"]);
  assert.deepEqual(replaced.files, []);
  assert.deepEqual(replaced.excluded, [
    { path: "src/a\nb", index: " D", head: " D" },
  ]);
});

test("a path matching a second lens requires explicit disambiguation", (t) => {
  const { run, git, write } = setup(t);
  write("tests", "fixture");
  write(":(exclude)other", "literal");
  git("add", "tests", ":(literal):(exclude)other");
  git("commit", "-qm", "path matching a lens");
  write(":(exclude)other", "modified");
  assert.deepEqual(run(["dead", ":(exclude)other"]).files, []);
  const conflict = run(["dead", "tests"], 2);
  assert.equal(conflict.path_hint, "./tests");
  assert.deepEqual(run(["dead", conflict.path_hint]).files, ["tests"]);
});

test("offers the supported lenses and rejects ambiguous input", (t) => {
  const { run } = setup(t);
  const lenses = [
    "async",
    "state",
    "modules",
    "defense",
    "dead",
    "tests",
    "suppressions",
    "races",
    "instructions",
    "simplify",
  ];
  const usage = run([], 2);
  assert.equal(usage.path_hint, undefined);
  assert.deepEqual(usage.lenses.sort(), lenses.sort());
  for (const args of [
    ["unknown"],
    ["constructor"],
    ["dead", "async"],
    ["tests", ".", "other"],
    ["tests", "--details"],
  ])
    run(args, 2);
  const result = run(["state", "chosen"]);
  assert.equal(result.lens, "state");
  assert.deepEqual(result.files, ["chosen"]);
  assert.equal(result.focus, undefined);
});

test("one custom focus uses the same scope and exclusions as a preset", (t) => {
  const { run, write } = setup(t);
  write("other", "edited");
  const focus = "  公開 API の複雑さ  ";
  const result = run(["--focus", focus]);
  assert.equal(result.lens, "custom");
  assert.equal(result.focus, focus);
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

for (const context of ["inside", "outside"] as const) {
  test(`standalone help succeeds ${context} Git without inspecting`, (t) => {
    const { root, run } = setup(t);
    const trace = join(root, "../help.trace");
    writeFileSync(trace, "");
    const result = run(
      ["--help"],
      0,
      context === "inside" ? root : join(root, ".."),
      {
        GIT_TRACE2_EVENT: trace,
      },
    );
    assert.equal(
      result.usage,
      "inspect.ts (LENS | --focus TEXT) [--submodules] [PATH]",
    );
    assert.equal(
      result.simplify,
      "inspect.ts simplify [--details] [--submodules] [PATH]",
    );
    assert.deepEqual(result.lenses, [
      "async",
      "state",
      "modules",
      "defense",
      "dead",
      "tests",
      "suppressions",
      "races",
      "instructions",
      "simplify",
    ]);
    assert.equal(readFileSync(trace, "utf8"), "");
    assert.equal(result.files, undefined);
    assert.equal(result.excluded, undefined);
  });
}

test("help with submodules remains invalid input with guidance", (t) => {
  const { run } = setup(t);
  const result = run(["--help", "--submodules"], 2);
  assert.match(result.simplify, /inspect\.ts simplify/);
  assert.ok(result.lenses.includes("tests"));
});

test("help as a tests path retains its explicit path hint", (t) => {
  const { run } = setup(t);
  assert.equal(run(["tests", "--help"], 2).path_hint, "./--help");
});

test("help as custom focus remains an inspection string", (t) => {
  const { run } = setup(t);
  const result = run(["--focus", "--help"]);
  assert.equal(result.lens, "custom");
  assert.equal(result.focus, "--help");
  assert.deepEqual(result.files, ["chosen", "other"]);
  assert.deepEqual(result.excluded, []);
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
  assert.match(doc, /only user-selected findings/i);
  assert.doesNotMatch(
    doc,
    /frequency × severity|publish\.ts|git (?:commit|push)|gh pr/i,
  );
});

test("instructions measures only clean documents in scope using filesystem bytes", (t) => {
  const { root, git, write, commit, run } = setup(t);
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
  commit();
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
  const { commit, write, run } = setup(t);
  write(
    "api.ts",
    'import {view} from "./view"; export const render = view; throw Error("never execute")',
  );
  write("bad.mts", "export const value = ;");
  write("view.tsx", "export const view = <div/>");
  write("empty.cts", "");
  write("pending.ts", "export const x = 1");
  commit();
  write("pending.ts", "export const x = 2");
  const result = run(["simplify"]);
  assert.deepEqual(result.files, ["chosen", "other"]);
  const api = { path: "api.ts", imports: ["./view"], exports: ["render"] };
  assert.deepEqual(result.modules, [
    api,
    { path: "bad.mts", error: "parse-failed" },
    { path: "empty.cts", imports: [], exports: [] },
    { path: "view.tsx", imports: [], exports: ["view"] },
  ]);
  assert.equal(result.documents, undefined);
  assert.equal(run(["--focus", "simplify"]).modules, undefined);
  assert.deepEqual(run(["simplify", "api.ts"]).modules, [api]);
});

test("a large inventory defers parsing until details or a narrow path are requested", (t) => {
  const { run, write, commit, root } = setup(t);
  mkdirSync(join(root, "lib"));
  const paths = Array.from({ length: 32 }, (_, i) => `lib/${i}.ts`).sort();
  for (const path of paths) write(path, "export const x=1");
  write("bad.ts", "export const x=;");
  commit();
  const summary = run(["simplify"]);
  assert.deepEqual(summary.module_counts, { ".": 1, lib: 32 });
  assert.equal(summary.modules, undefined);
  assert.deepEqual(summary.files, ["bad.ts", "chosen", ...paths, "other"]);
  const modules = paths.map((path) => ({ path, imports: [], exports: ["x"] }));
  const invalid = { path: "bad.ts", error: "parse-failed" };
  const details = run(["simplify", "--details"]);
  assert.deepEqual(details.modules, [invalid, ...modules]);
  assert.deepEqual(details.files, ["chosen", "other"]);
  assert.deepEqual(run(["simplify", "bad.ts"]).modules, [invalid]);
  assert.deepEqual(run(["simplify", "lib"]).modules, modules);
});
