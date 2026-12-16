/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");

const launchCases = {
  "launch-agree": "agree on an unchanged Issue",
  "launch-body": "body on an accepted and committed worktree",
  "fixture-copy": "implemented\\(\\) returns separate copies",
};

for (const cwd of [".", "skills/implement"]) {
  test(`bun test from ${cwd} without --parallel cleans launch-* under a Unicode temp path`, { timeout: 300_000 }, () => {
    const scratch = mkdtempSync(join(tmpdir(), "一時領域-"));
    try {
      const paths = Object.keys(launchCases).map(file => relative(cwd, `skills/implement/tests/${file}.test.ts`));
      const result = spawnSync(process.execPath, ["test", "--timeout=300000", "-t", `^(${Object.values(launchCases).join("|")})`, ...paths], {
        cwd: join(REPO_ROOT, cwd), env: { ...process.env, TMPDIR: scratch, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined }, encoding: "utf8",
      });
      const output = result.stdout + result.stderr;
      assert.equal(result.status, 0, output);
      for (const name of Object.values(launchCases)) assert.match(output, new RegExp(`[(]pass[)] ${name}`));
      assert.deepEqual(readdirSync(scratch).filter(name => name.startsWith("launch-")), []);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

test("every test file under skills that imports _launch-fixture.ts calls useLaunchFixture at its top level", () => {
  const importers = readdirSync(join(REPO_ROOT, "skills"), { recursive: true, encoding: "utf8" })
    .filter((path) => /\.test\.[jt]s$/.test(path))
    .map((path) => join(REPO_ROOT, "skills", path))
    .filter((path) => /from "[^"]*_launch-fixture\.ts"/.test(readFileSync(path, "utf8")));
  assert.ok(importers.length > 0, "no test file imports _launch-fixture.ts");
  const missing = importers.filter((path) => !/^useLaunchFixture\(\);$/m.test(readFileSync(path, "utf8")));
  assert.deepEqual(missing.map((path) => relative(REPO_ROOT, path)), []);
});
