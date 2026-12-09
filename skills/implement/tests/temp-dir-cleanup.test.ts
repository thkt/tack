/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const leftoversAfterBunTest = (cwd: string, files: string[], prefix: string): string[] => {
  const scratch = mkdtempSync(join(tmpdir(), "temp-dir-cleanup-"));
  try {
    const result = spawnSync(process.execPath, ["test", "--timeout=300000", ...files], {
      cwd: join(REPO_ROOT, cwd),
      env: { ...process.env, TMPDIR: scratch },
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.status, 0, output);
    assert.match(output, /\b[1-9]\d* pass\b/, output);
    return readdirSync(scratch).filter((name) => name.startsWith(prefix));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

test("one bun test without --parallel over two test files that use _launch-fixture.ts exits 0 and leaves no launch-* entry in its TMPDIR", { timeout: 300_000 }, () => {
  const files = ["skills/implement/tests/launch-agree.test.ts", "skills/implement/tests/launch-body.test.ts"];
  assert.deepEqual(leftoversAfterBunTest(".", files, "launch-"), []);
});

test("one bun test without --parallel from skills/implement over two test files that use _launch-fixture.ts exits 0 and leaves no launch-* entry in its TMPDIR", { timeout: 300_000 }, () => {
  const files = ["tests/launch-agree.test.ts", "tests/launch-body.test.ts"];
  assert.deepEqual(leftoversAfterBunTest("skills/implement", files, "launch-"), []);
});

test("every test file under skills that imports _launch-fixture.ts calls useLaunchFixture at its top level", () => {
  const importers = readdirSync(join(REPO_ROOT, "skills"), { recursive: true, encoding: "utf8" })
    .filter((path) => /\.test\.[jt]s$/.test(path))
    .map((path) => join(REPO_ROOT, "skills", path))
    .filter((path) => /from "[^"]*_launch-fixture\.ts"/.test(readFileSync(path, "utf8")));
  assert.ok(importers.length > 0, "no test file imports _launch-fixture.ts");
  const missing = importers.filter((path) => !/^useLaunchFixture\(\);$/m.test(readFileSync(path, "utf8")));
  assert.deepEqual(missing.map((path) => relative(REPO_ROOT, path)), []);
});

test("bun test over claude-child.test.ts exits 0 and leaves no claude-* entry in its TMPDIR", { timeout: 300_000 }, () => {
  assert.deepEqual(leftoversAfterBunTest(".", ["skills/implement/tests/claude-child.test.ts"], "claude-"), []);
});

test("bun test over agy-child.test.ts exits 0 and leaves no agy-* entry in its TMPDIR", { timeout: 300_000 }, () => {
  assert.deepEqual(leftoversAfterBunTest(".", ["skills/implement/tests/agy-child.test.ts"], "agy-"), []);
});

test("bun test over codex-child.test.ts exits 0 and leaves no codex-* entry in its TMPDIR", { timeout: 300_000 }, () => {
  assert.deepEqual(leftoversAfterBunTest(".", ["skills/implement/tests/codex-child.test.ts"], "codex-"), []);
});
