/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const cli = join(import.meta.dirname, "../../../bin/tack-verify.ts");

async function waitForMarker(file: string, child: ReturnType<typeof spawn>) {
  for (let i = 0; i < 300 && !existsSync(file) && child.exitCode === null; i++)
    await delay(20);
  assert.ok(existsSync(file));
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "revision-test-"));
  const cwd = join(root, "repo");
  const temp = join(root, "temp");
  const options = {
    cwd,
    env: {
      ...process.env,
      TMPDIR: temp,
      LAUNCH_SWEEP_PLACES: "",
      PATH: "/usr/bin:/bin",
    },
  };
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  mkdirSync(cwd);
  mkdirSync(temp);
  git("init", "-q");
  mkdirSync(join(cwd, "support"));
  const app = { name: "app", dependencies: { support: "workspace:*" } };
  const support = { name: "support", version: "1.0.0" };
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ ...app, workspaces: ["support"] }),
  );
  writeFileSync(join(cwd, "support/package.json"), JSON.stringify(support));
  writeFileSync(
    join(cwd, "bun.lock"),
    JSON.stringify({
      lockfileVersion: 2,
      configVersion: 1,
      workspaces: { "": app, support },
      packages: { support: ["support@workspace:support"] },
    }),
  );
  for (const version of ["old", "fix"]) {
    writeFileSync(join(cwd, "version"), version);
    git("add", ".");
    git(
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-qm",
      version,
    );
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
    for (const [ref, version, status] of [
      ["HEAD~1", "old", 7],
      ["HEAD", "fix", 0],
    ] as const) {
      const result = spawnSync(
        process.execPath,
        [
          cli,
          ref,
          "--",
          process.execPath,
          "-e",
          `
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
      `,
        ],
        { ...options, encoding: "utf8" },
      );
      assert.equal(result.status, status, result.stderr);
      assert.equal(result.stdout.trim(), version);
      assert.deepEqual(readdirSync(temp), ["saved.log"]);
    }
    assert.equal(readFileSync(join(options.cwd, "version"), "utf8"), "resume");
    assert.equal(readFileSync(join(temp, "saved.log"), "utf8"), "log");
    assert.ok(!existsSync(join(options.cwd, "support/version")));
    for (const dir of ["", "support"])
      assert.deepEqual(
        readdirSync(join(options.cwd, dir, "node_modules/.vitest-cache")),
        ["seed"],
      );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an invalid lockfile stops before verification and releases the failed installation", () => {
  const { root, options, temp, git } = fixture();
  try {
    writeFileSync(join(options.cwd, "bun.lock"), "invalid");
    git(
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-qm",
      "broken",
      "--",
      "bun.lock",
    );
    const marker = join(root, "ran");
    const result = spawnSync(
      process.execPath,
      [cli, "HEAD", "--", "touch", marker],
      options,
    );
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
    const child = spawn(
      process.execPath,
      [
        cli,
        "HEAD",
        "--",
        process.execPath,
        "-e",
        `
      const fs = require("node:fs");
      fs.writeFileSync("node_modules/owner", "${name}");
      fs.writeFileSync(${JSON.stringify(marker)}, process.cwd());
      setTimeout(() => process.exit(2), 15000);
      setInterval(() => {
        if (fs.existsSync("finish")) process.exit(fs.readFileSync("node_modules/owner","utf8") === "${name}" ? 0 : 1);
      }, 20);
    `,
      ],
      { ...options, stdio: "ignore" },
    );
    return { marker, child, done: once(child, "exit") };
  };
  const a = start("a");
  const b = start("b");
  try {
    for (const run of [a, b]) await waitForMarker(run.marker, run.child);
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

for (const placement of ["outside", "inside", "symlink", "root"] as const) {
  test(`source-only dependencies cannot be resolved with TMPDIR placement: ${placement}`, () => {
    const { root, options, temp, git } = fixture();
    try {
      const inside = join(options.cwd, ".tmp");
      mkdirSync(inside);
      const link = join(root, "alias");
      symlinkSync(inside, link);
      const parent = {
        outside: temp,
        inside,
        symlink: link,
        root: options.cwd,
      }[placement];
      const dep = join(options.cwd, "node_modules/probe-package");
      mkdirSync(dep);
      writeFileSync(join(dep, "index.js"), "");
      writeFileSync(
        join(options.cwd, "test.cjs"),
        `
        const { dirname, join } = require("node:path");
        let file;
        try { file = require.resolve("probe-package"); }
        catch (error) { if (error.code === "MODULE_NOT_FOUND") process.exit(0); throw error; }
        require("node:fs").writeFileSync(join(dirname(file), "../.vitest-cache/seed"), "changed");
      `,
      );
      git("add", "test.cjs");
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-qm",
        "probe",
      );
      const result = spawnSync(
        process.execPath,
        [cli, "HEAD", "--", process.execPath, "test.cjs"],
        {
          cwd: options.cwd,
          env: { ...options.env, TMPDIR: parent },
          encoding: "utf8",
        },
      );
      assert.equal(
        readFileSync(
          join(options.cwd, "node_modules/.vitest-cache/seed"),
          "utf8",
        ),
        "original",
      );
      if (placement === "outside")
        assert.equal(result.status, 0, result.stderr);
      else {
        assert.equal(result.status, 1);
        assert.match(
          result.stderr,
          /TMPDIR must be outside the source repository/,
        );
      }
      assert.deepEqual(readdirSync(inside), []);
      assert.deepEqual(readdirSync(temp), ["saved.log"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const base of [
  "absolute module",
  "no origin",
  "absolute origin",
  "relative origin",
  "private origin",
]) {
  test(`submodule checkout uses the source remote: ${base}`, () => {
    const { root, options, temp, git } = fixture();
    try {
      const remote = base === "no origin" ? root : join(root, "remote");
      const library = join(remote, "lib.git");
      git("clone", "-q", "--bare", ".", library);
      const origin =
        base === "relative origin"
          ? "../remote/app.git"
          : base === "private origin"
            ? "https://user:secret-probe@example.invalid/app.git"
            : join(remote, "app.git");
      if (base !== "no origin") git("remote", "add", "origin", origin);
      const url = base === "absolute module" ? library : "../lib.git";
      writeFileSync(
        join(options.cwd, ".gitmodules"),
        `[submodule "lib"]\npath = lib\nurl = ${url}\n`,
      );
      git("add", ".gitmodules");
      git(
        "update-index",
        "--add",
        "--cacheinfo",
        "160000",
        git("rev-parse", "HEAD~1").toString().trim(),
        "lib",
      );
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-qm",
        "vendor",
      );
      const result = spawnSync(
        process.execPath,
        [cli, "HEAD", "--", "cat", "lib/version"],
        {
          cwd: options.cwd,
          env: { ...options.env, GIT_ALLOW_PROTOCOL: "file" },
          encoding: "utf8",
        },
      );
      assert.doesNotMatch(result.stderr + result.stdout, /secret-probe/);
      if (base === "private origin") assert.notEqual(result.status, 0);
      else {
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, "old");
      }
      assert.deepEqual(readdirSync(temp), ["saved.log"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const [signal, wrapped] of [
  ["SIGTERM", false],
  ["SIGTERM", true],
  ["SIGHUP", true],
] as const) {
  test(`${signal} lets the command stop a detached writer before cleanup, wrapped=${wrapped}`, async () => {
    const { root, options, temp } = fixture();
    const ready = join(root, "ready");
    const late = join(root, "late");
    const writer = `
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(ready)}, "ready");
      setTimeout(() => fs.writeFileSync(${JSON.stringify(late)}, "late"), 600);
    `;
    const script = `
      const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(writer)}], { detached: true, stdio: "ignore" });
      process.on("${signal}", () => setTimeout(() => child.kill(), 100));
      child.on("exit", () => process.exit(0));
    `;
    const command = [process.execPath, "-e", script];
    if (wrapped) command.unshift("sh", "-c", '"$@"; exit $?', "wrapper");
    const child = spawn(process.execPath, [cli, "HEAD", "--", ...command], {
      ...options,
      stdio: "ignore",
    });
    const done = once(child, "exit");
    try {
      await waitForMarker(ready, child);
      child.kill(signal);
      assert.equal((await done)[0], signal === "SIGTERM" ? 143 : 129);
      await delay(700);
      assert.ok(!existsSync(late));
      assert.deepEqual(readdirSync(temp), ["saved.log"]);
    } finally {
      if (child.exitCode === null) child.kill();
      await done;
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("Bun resolves its package store inside the disposable directory", () => {
  const { root, options, temp } = fixture();
  try {
    const result = spawnSync(
      process.execPath,
      [cli, "HEAD", "--", "bun", "pm", "cache"],
      {
        cwd: options.cwd,
        env: { ...options.env, BUN_INSTALL_CACHE_DIR: join(root, "shared") },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const cache = result.stdout.trim();
    assert.ok(
      cache.startsWith(join(realpathSync(temp), "tack-verify-")),
      cache,
    );
    assert.ok(!existsSync(cache));
    assert.deepEqual(readdirSync(temp), ["saved.log"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("successive revisions cannot share an undeclared dependency above TMPDIR", () => {
  const { root, options, temp } = fixture();
  try {
    const probe = join(root, "node_modules/probe-package");
    const cache = join(root, "node_modules/.vitest-cache");
    mkdirSync(probe, { recursive: true });
    mkdirSync(cache);
    writeFileSync(
      join(probe, "index.js"),
      `
      const fs = require("node:fs");
      const last = __dirname + "/../.vitest-cache/last";
      module.exports = fs.existsSync(last) ? fs.readFileSync(last, "utf8") : "empty";
      fs.writeFileSync(last, "used");
    `,
    );
    const results = ["HEAD~1", "HEAD"].map((ref) =>
      spawnSync(
        process.execPath,
        [
          cli,
          ref,
          "--",
          process.execPath,
          "-e",
          'console.log(require("probe-package"))',
        ],
        { ...options, encoding: "utf8" },
      ),
    );
    assert.deepEqual(
      results.map((result) => result.stdout.trim()),
      ["", ""],
    );
    assert.deepEqual(readdirSync(cache), []);
    for (const result of results) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /TMPDIR.*node_modules/);
    }
    assert.deepEqual(readdirSync(temp), ["saved.log"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  "the three-second grace period includes time spent waiting for the wrapper",
  { timeout: 12000 },
  async () => {
    const { root, options, temp } = fixture();
    const ready = join(root, "ready");
    const worker = `
    process.on("SIGTERM", () => {});
    require("node:fs").writeFileSync(${JSON.stringify(ready)}, "ready");
    setTimeout(() => process.exit(0), 6500);
  `;
    const wrapper = `
    process.on("SIGTERM", () => setTimeout(() => process.exit(0), 1500));
    require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(worker)}], { stdio: "ignore" });
  `;
    const child = spawn(
      process.execPath,
      [cli, "HEAD", "--", process.execPath, "-e", wrapper],
      { ...options, stdio: "ignore" },
    );
    const done = once(child, "exit");
    try {
      await waitForMarker(ready, child);
      const start = performance.now();
      child.kill("SIGTERM");
      assert.equal((await done)[0], 143);
      const elapsed = performance.now() - start;
      assert.ok(elapsed >= 2800 && elapsed < 4300, String(elapsed));
      assert.deepEqual(readdirSync(temp), ["saved.log"]);
    } finally {
      if (child.exitCode === null) child.kill();
      await done;
      rmSync(root, { recursive: true, force: true });
    }
  },
);
