import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { GIT_ENV, withTempRepo } from "./_git-repo.ts";

const home = join(import.meta.dirname, "../../..");
const cli = join(home, "bin/rein");

test("the pinned CLI classifies and selects tests in the requested relative checkout", () => {
  withTempRepo((repo) => {
    const write = (name: string, body: string) => writeFileSync(join(repo, name), body);
    write("package.json", JSON.stringify({ packageManager: "bun@1.4.5" }));
    write(".gitignore", ".rein-records/\n");
    write(".rein.json", JSON.stringify({ runner: "bun", testGlobs: ["*.test.ts"] }));
    write("value.ts", "export const value = 1;");
    write("value.test.ts", 'import {test, expect} from "bun:test"; import {value} from "./value.ts"; test("reads value", () => expect(value).toBePositive());');
    write("other.test.ts", 'import {test, expect} from "bun:test"; test("unrelated", () => expect(true).toBe(true));');
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env: GIT_ENV });
    git("add", ".");
    git("commit", "-qm", "fixture");
    const run = (...args: string[]) => execFileSync(cli, ["--repo", relative(home, repo), ...args], {
      cwd: home, encoding: "utf8", env: { ...process.env, REIN_FULL: undefined, REIN_BASE: undefined },
    });
    const tests = ["other.test.ts", "value.test.ts"];
    assert.deepEqual(JSON.parse(run("classification", "--json")), { all: tests, quality: tests, assurance: [] });
    write("value.ts", "export const value = 2;");
    run("affected", "--base", "HEAD");
    write("value.ts", "export const value = 3;");
    const selected = run("affected", "--base", "HEAD", "--explain");
    assert.match(selected, /value\.test\.ts/);
    assert.doesNotMatch(selected, /other\.test\.ts/);
  });
});

test("an uninitialized submodule cannot fall back to a successful rein on PATH", () => {
  withTempRepo((repo) => {
    mkdirSync(join(repo, "bin"));
    writeFileSync(join(repo, "bin/rein"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const result = spawnSync(cli, ["classification"], {
      cwd: repo, encoding: "utf8", env: { ...process.env, PATH: join(repo, "bin") + ":" + process.env.PATH },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /git submodule update --init/);
  });
});
