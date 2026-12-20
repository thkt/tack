/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const cli = join(import.meta.dirname, "../../../bin/tack-verify.ts");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "revision-test-"));
  const cwd = join(root, "repo");
  const temp = join(root, "temp");
  const options = { cwd, env: { ...process.env, TMPDIR: temp, LAUNCH_SWEEP_PLACES: "", PATH: "/usr/bin:/bin" } };
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  mkdirSync(cwd);
  mkdirSync(temp);
  git("init", "-q");
  mkdirSync(join(cwd, "support"));
  const app = { name: "app", dependencies: { support: "workspace:*" } };
  const support = { name: "support", version: "1.0.0" };
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ ...app, workspaces: ["support"] }));
  writeFileSync(join(cwd, "support/package.json"), JSON.stringify(support));
  writeFileSync(join(cwd, "bun.lock"), JSON.stringify({ lockfileVersion: 2, configVersion: 1,
    workspaces: { "": app, support }, packages: { support: ["support@workspace:support"] } }));
  for (const version of ["old", "fix"]) {
    writeFileSync(join(cwd, "version"), version);
    git("add", ".");
    git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", version);
  }
  for (const dir of ["", "support"]) {
    const cache = join(cwd, dir, "node_modules/.vitest-cache");
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, "seed"), "original");
  }
  writeFileSync(join(cwd, "version"), "resume");
  writeFileSync(join(temp, "saved.log"), "log");
  return { root, options, temp, git };
}

test("checks the requested revision with local dependencies and preserves external state on success and failure", () => {
  const { root, options, temp } = fixture();
  try {
    for (const [ref, version, status] of [["HEAD~1", "old", 7], ["HEAD", "fix", 0]] as const) {
      const result = spawnSync(process.execPath, [cli, ref, "--", process.execPath, "-e", `
        const fs = require("node:fs");
        console.log(fs.readFileSync("version","utf8"));
        fs.writeFileSync("node_modules/support/version","local");
        if (fs.readFileSync("support/version","utf8") !== "local") process.exit(3);
        for (const dir of ["node_modules","support/node_modules"]) {
          fs.mkdirSync(dir + "/.vitest-cache", {recursive:true});
          if (fs.readdirSync(dir + "/.vitest-cache").length) process.exit(4);
          fs.writeFileSync(dir + "/.vitest-cache/new","cache");
        }
        process.exit(${status});
      `], { ...options, encoding: "utf8" });
      assert.equal(result.status, status, result.stderr);
      assert.equal(result.stdout.trim(), version);
      assert.deepEqual(readdirSync(temp), ["saved.log"]);
    }
    assert.equal(readFileSync(join(options.cwd, "version"), "utf8"), "resume");
    assert.equal(readFileSync(join(temp, "saved.log"), "utf8"), "log");
    assert.ok(!existsSync(join(options.cwd, "support/version")));
    for (const dir of ["", "support"])
      assert.deepEqual(readdirSync(join(options.cwd, dir, "node_modules/.vitest-cache")), ["seed"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an invalid lockfile stops before verification and releases the failed installation", () => {
  const { root, options, temp, git } = fixture();
  try {
    writeFileSync(join(options.cwd, "bun.lock"), "invalid");
    git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "broken", "--", "bun.lock");
    const marker = join(root, "ran");
    const result = spawnSync(process.execPath, [cli, "HEAD", "--", "touch", marker], options);
    assert.ok(result.status);
    assert.ok(!existsSync(marker));
    assert.deepEqual(readdirSync(temp), ["saved.log"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("interrupting one verification leaves the other running in its own copy", async () => {
  const { root, options, temp } = fixture();
  const start = (name: string) => {
    const marker = join(root, name);
    const child = spawn(process.execPath, [cli, "HEAD", "--", process.execPath, "-e", `
      const fs = require("node:fs");
      fs.writeFileSync("node_modules/owner", "${name}");
      fs.writeFileSync(${JSON.stringify(marker)}, process.cwd());
      setTimeout(() => process.exit(2), 15000);
      setInterval(() => {
        if (fs.existsSync("finish")) process.exit(fs.readFileSync("node_modules/owner","utf8") === "${name}" ? 0 : 1);
      }, 20);
    `], { ...options, stdio: "ignore" });
    return { marker, child, done: once(child, "exit") };
  };
  const a = start("a");
  const b = start("b");
  try {
    for (const run of [a, b]) {
      for (let i = 0; i < 300 && !existsSync(run.marker) && run.child.exitCode === null; i++) await delay(20);
      assert.ok(existsSync(run.marker));
    }
    const first = readFileSync(a.marker, "utf8");
    const second = readFileSync(b.marker, "utf8");
    assert.notEqual(first, second);
    a.child.kill("SIGTERM");
    assert.equal((await a.done)[0], 143);
    assert.ok(!existsSync(first));
    writeFileSync(join(second, "finish"), "");
    assert.equal((await b.done)[0], 0);
    assert.deepEqual(readdirSync(temp), ["saved.log"]);
  } finally {
    for (const run of [a, b]) if (run.child.exitCode === null) run.child.kill();
    await Promise.all([a.done, b.done]);
    rmSync(root, { recursive: true, force: true });
  }
});
