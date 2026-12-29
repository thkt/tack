import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { GIT_ENV, withTempRepo } from "./fixtures/repository.ts";

const home = join(import.meta.dirname, "../../..");
const cli = join(home, "bin/rein");

test("the pinned CLI classifies and selects tests in the requested relative checkout", () => {
  withTempRepo((repo) => {
    const write = (name: string, body: string) =>
      writeFileSync(join(repo, name), body);
    write("package.json", JSON.stringify({ packageManager: "bun@1.4.5" }));
    mkdirSync(join(repo, ".rein"));
    write(
      ".rein/config.json",
      JSON.stringify({ runner: "bun", testGlobs: ["*.test.ts"] }),
    );
    write("value.ts", "export const value = 1;");
    write(
      "value.test.ts",
      'import {test, expect} from "bun:test"; import {value} from "./value.ts"; test("reads value", () => expect(value).toBePositive());',
    );
    write(
      "other.test.ts",
      'import {test, expect} from "bun:test"; test("unrelated", () => expect(true).toBe(true));',
    );
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, env: GIT_ENV });
    git("add", ".");
    git("commit", "-qm", "fixture");
    const run = (...args: string[]) =>
      execFileSync(cli, ["--repo", relative(home, repo), ...args], {
        cwd: home,
        encoding: "utf8",
        env: { ...process.env, REIN_FULL: undefined, REIN_BASE: undefined },
      });
    const tests = ["other.test.ts", "value.test.ts"];
    assert.deepEqual(JSON.parse(run("classification", "--json")), {
      all: tests,
      quality: tests,
      assurance: [],
    });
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
    writeFileSync(join(repo, "bin/rein"), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
    const result = spawnSync(cli, ["classification"], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, PATH: join(repo, "bin") + ":" + process.env.PATH },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /git submodule update --init/);
  });
});

for (const source of ["target", "workspace", "missing", "system"]) {
  test(`bun run rein resolves prepare in the target checkout (${source})`, () => {
    withTempRepo((tack) =>
      withTempRepo((repo) => {
        const pin = execFileSync("git", ["rev-parse", ":rein"], {
          cwd: home,
          encoding: "utf8",
        }).trim();
        execFileSync(
          "git",
          ["update-index", "--add", "--cacheinfo", `160000,${pin},rein`],
          { cwd: tack },
        );
        for (const name of ["bin", "rein", "package.json"])
          symlinkSync(join(home, name), join(tack, name));
        const target = join(repo, "packages", "test project");
        mkdirSync(target, { recursive: true });
        const command = (root: string, label: string, status: number) => {
          const bin = join(root, "node_modules/.bin");
          mkdirSync(bin, { recursive: true });
          writeFileSync(
            join(bin, "build-fixture"),
            `#!/bin/sh\necho ${label} > result\nexit ${status}\n`,
            { mode: 0o755 },
          );
        };
        command(tack, "home", 0);
        if (source === "workspace" || source === "target")
          command(repo, "workspace", 42);
        if (source === "target") command(target, "target", 42);
        writeFileSync(
          join(target, "package.json"),
          JSON.stringify({ packageManager: "bun@1.4.5" }),
        );
        const prepare =
          source === "system"
            ? ["sh", "-c", "echo system > result"]
            : ["build-fixture"];
        mkdirSync(join(target, ".rein"));
        writeFileSync(
          join(target, ".rein/config.json"),
          JSON.stringify({
            runner: "bun",
            testGlobs: ["*.test.ts"],
            prepare,
          }),
        );
        writeFileSync(
          join(target, "sample.test.ts"),
          'import {test} from "node:test"; test("ok", () => {});',
        );
        execFileSync("git", ["commit", "--allow-empty", "-qm", "base"], {
          cwd: repo,
          env: GIT_ENV,
        });
        const run = spawnSync(
          process.execPath,
          [
            "run",
            "rein",
            "--repo",
            relative(tack, target),
            "affected",
            "--base",
            "HEAD",
          ],
          {
            cwd: tack,
            encoding: "utf8",
            env: { ...process.env, REIN_FULL: "1" },
          },
        );
        const result = join(target, "result");
        assert.equal(
          existsSync(result) ? readFileSync(result, "utf8").trim() : "missing",
          source,
          run.stderr,
        );
        assert.equal(run.status, source === "system" ? 0 : 1, run.stderr);
      }),
    );
  });
}
