import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GIT_ENV, withTempRepo } from "./fixtures/repository.ts";

const root = join(import.meta.dirname, "../../..");

test("style lint warns on JS and TS without blocking sequential or cleanup code", () => {
  const restricted = "eslint(no-restricted-syntax)";
  const cases = [
    ["for (let i = 0; i < 3; i++) run(i)"],
    ["for (const x of xs) run(x)"],
    ["for (const x of xs) out.push(f(x))", restricted],
    ["for (const x of xs) { out.push(x) }", restricted],
    ["for (const x of xs) { if (x) break; out.push(x) }"],
    ["xs.forEach(run)", restricted],
    ["xs?.forEach(run)", restricted],
    ["try { run() } catch (e) { report(e) }"],
    ["try { run() } catch {}", restricted],
    ["function f(){ try { return run() } catch { return null } }", restricted],
    ["if (a) { if (b) { if (c) run() } }", "eslint(max-depth)"],
    [
      "function f(x) { if (x) return x; else return 0 }",
      "eslint(no-else-return)",
    ],
    [
      "function f(x) { if (x) return x; else if (y) run() }",
      "eslint(no-else-return)",
    ],
    ["let x = 1", "eslint(prefer-const)"],
    ["const x = a ? b ? c : d : e", "unicorn(no-nested-ternary)"],
    ["for await (const x of stream) run(x)", undefined, "mjs"],
    ["try { run() } finally { cleanup() }"],
    ["function f(x) { if (!x) return; if (!x.ok) return; run(x) }"],
    ["xs.filter(ok).map(transform).reduce(sum, 0)"],
    ["const f = (xs: number[]) => xs.map(x => x * 2)", undefined, "ts"],
    ["const f = (xs: number[]) => xs.forEach(run)", restricted, "ts"],
  ] as const;
  using directory = mkdtempDisposableSync(join(tmpdir(), "tack-style-"));
  const expected = cases.flatMap(([code, rule, ext = "js"], index) => {
    const name = index + "." + ext;
    writeFileSync(join(directory.path, name), code);
    return rule ? [name + ":warning:" + rule] : [];
  });
  const config = join(root, "bunfig.style.toml");
  const output = execFileSync(
    process.execPath,
    [`--config=${config}`, "lint", "--no-script", "-f", "json", "."],
    { cwd: directory.path, encoding: "utf8" },
  );
  const {
    diagnostics,
    number_of_files,
  }: {
    diagnostics: { filename: string; severity: string; code: string }[];
    number_of_files: number;
  } = JSON.parse(output);
  assert.equal(number_of_files, cases.length);
  assert.deepEqual(
    diagnostics.map((d) => [d.filename, d.severity, d.code].join(":")).sort(),
    expected.sort(),
  );
});

test("a nested project can import bun:test without inheriting tack lint rules", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tack-parent-"));
  copyFileSync(join(root, "bunfig.toml"), join(dir.path, "bunfig.toml"));
  const cwd = join(dir.path, "repos", "example");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "bunfig.toml"), "[install]\n");
  writeFileSync(join(cwd, "sample.ts"), 'export { test } from "bun:test";');
  const result = spawnSync(
    process.execPath,
    ["lint", "--no-script", "sample.ts"],
    {
      cwd,
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("mandatory lint rejects rethrows, duplicate conditions and redundant async wrapping", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tack-rules-"));
  writeFileSync(
    join(dir.path, "sample.ts"),
    `
    export { test } from "bun:test";
    export function read() { try { return load() } catch(e) { throw e } }
    export function check(x) { if(x) return 1; else if(x) return 2 }
    export async function value() { return Promise.resolve(1) }
  `,
  );
  const result = spawnSync(
    process.execPath,
    [
      `--config=${join(root, "bunfig.lint.toml")}`,
      "lint",
      "--no-script",
      "-f",
      "json",
      ".",
    ],
    { cwd: dir.path, encoding: "utf8" },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(
    JSON.parse(result.stdout)
      .diagnostics.map((d: { code: string }) => d.code)
      .sort(),
    [
      "eslint(no-dupe-else-if)",
      "eslint(no-restricted-imports)",
      "eslint(no-useless-catch)",
      "unicorn(no-useless-promise-resolve-reject)",
    ],
  );
});

test("style advice follows staged or working lines and includes new files", () =>
  withTempRepo((cwd) => {
    const run = (cmd: string, ...args: string[]) =>
      execFileSync(cmd, args, { cwd, env: GIT_ENV, encoding: "utf8" });
    for (const name of ["bin", "hooks", "proofs", "skills"])
      mkdirSync(join(cwd, name));
    for (const name of [
      "package.json",
      "bunfig.style.toml",
      "bunfig.lint.toml",
      "bin/lint-lines.ts",
    ])
      copyFileSync(join(root, name), join(cwd, name));
    const file = join(cwd, "skills/a b.ts");
    const old = "xs.forEach(run);\n";
    writeFileSync(file, old + "first();\nsecond();\n");
    run("git", "add", ".");
    run("git", "commit", "-qm", "base");
    writeFileSync(file, old + "ys.forEach(run);\nsecond();\n");
    run("git", "add", "skills");
    writeFileSync(file, old + "first();\nzs.forEach(run);\n");
    writeFileSync(join(cwd, "skills/new.ts"), old);
    const staged = run(process.execPath, "run", "lint:staged");
    assert.match(staged, /a b\.ts:2:/);
    assert.doesNotMatch(staged, /a b\.ts:[13]:|new\.ts/);
    const changed = run(process.execPath, "run", "lint:changed");
    assert.match(changed, /a b\.ts:3:/);
    assert.match(changed, /new\.ts:1:/);
    assert.doesNotMatch(changed, /a b\.ts:[12]:/);
    writeFileSync(file, "try { run() } catch (e) { throw e }\n");
    const invalid = spawnSync(process.execPath, ["run", "lint:changed"], {
      cwd,
      env: GIT_ENV,
      encoding: "utf8",
    });
    const style = run(process.execPath, "run", "lint:style", "--format=json");
    assert.doesNotMatch(style, /no-useless-catch/);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stdout, /no-useless-catch/);
  }));

test("check:edit checks only named files, reports independent failures together and keeps style advisory", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tack-edit-"));
  const cwd = dir.path;
  for (const name of ["bunfig.lint.toml", "bunfig.style.toml"])
    copyFileSync(join(root, name), join(cwd, name));
  writeFileSync(join(cwd, "tsconfig.json"), '{"include":["*.ts"]}');
  writeFileSync(
    join(cwd, "sgconfig.yml"),
    "ruleDirs: [" + JSON.stringify(join(root, "ast-grep/rules")) + "]\n",
  );
  writeFileSync(join(cwd, "good name.ts"), "export const n = 1;");
  writeFileSync(join(cwd, "note.cjs"), "items.forEach(run);");
  writeFileSync(join(cwd, "bad.ts"), 'export const n: number = "bad";');
  writeFileSync(join(cwd, "bad.cjs"), "try { run() } catch (e) { throw e }");
  writeFileSync(
    join(cwd, "guard.ts"),
    "export function f() { const result = 42; return result; }",
  );
  const check = (...files: string[]) => {
    const result = spawnSync(
      process.execPath,
      [join(root, "bin/check-edit.ts"), ...files],
      { cwd, encoding: "utf8" },
    );
    return { status: result.status, log: result.stdout + result.stderr };
  };
  const ok = check("good name.ts", "note.cjs");
  assert.equal(ok.status, 0, ok.log);
  assert.match(ok.log, /no-restricted-syntax/);
  const failed = check("bad.ts", "bad.cjs", "guard.ts");
  assert.equal(failed.status, 1, failed.log);
  assert.match(failed.log, /TS2322/);
  assert.match(failed.log, /no-useless-catch/);
  assert.match(failed.log, /no-immediate-return-variable/);
  const empty = check();
  assert.equal(empty.status, 2);
  assert.match(empty.log, /Usage: /);
});
