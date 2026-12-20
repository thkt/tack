#!/usr/bin/env bun
/// <reference types="node" />
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve as absolute, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runnerOf } from "../skills/_lib/repository.ts";
import { createTempDir, removeTempDir } from "../skills/_lib/sweep-temp-dirs.ts";
import { endGroup } from "../skills/implement/scripts/command-group.ts";

function sourceOrigin(root: string) {
  const result = spawnSync("git", ["config", "--get", "remote.origin.url"], { cwd: root, encoding: "utf8" });
  if (result.status === 1) return root;
  if (result.status !== 0) throw new Error("Cannot read source origin");
  const url = result.stdout.trimEnd();
  return /^[^/]+:/.test(url) ? url : absolute(root, url);
}

function groupExists(pid: number) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function checkAncestors(parent: string) {
  for (let dir = parent; ; dir = dirname(dir)) {
    const modules = join(dir, "node_modules");
    if (lstatSync(modules, { throwIfNoEntry: false })) {
      throw new Error("Choose a TMPDIR without shared node_modules in its ancestry: " + modules);
    }
    if (dir === dirname(dir)) break;
  }
}

async function verify(ref: string, command: string[]) {
  const resolve = (...args: string[]) => execFileSync("git", ["rev-parse", ...args], { encoding: "utf8" }).trimEnd();
  const root = realpathSync(resolve("--show-toplevel"));
  const parent = realpathSync(tmpdir());
  const path = relative(root, parent);
  if (path !== ".." && !path.startsWith(".." + sep)) {
    throw new Error("TMPDIR must be outside the source repository: " + parent);
  }
  const commit = resolve("--verify", "--end-of-options", ref + "^{commit}");
  const scratch = createTempDir("tack-verify-", parent);
  const cwd = join(scratch, "repo");
  const temp = join(scratch, "tmp");
  const cache = join(scratch, "bun-cache");
  const paths = (process.env.PATH ?? "").split(delimiter).filter(dir => !dir.includes("node_modules/"));
  if (process.versions.bun) paths.unshift(dirname(process.execPath));
  const env: NodeJS.ProcessEnv = {
    ...process.env, BUN_INSTALL_CACHE_DIR: cache, TMPDIR: temp, TEMP: temp, TMP: temp, PWD: cwd, PATH: paths.join(delimiter),
  };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "NODE_PATH", "INIT_CWD", "npm_config_local_prefix"]) delete env[key];

  let interrupted = 0;
  let active: number | undefined;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const stop = (signal: NodeJS.Signals) => {
    if (interrupted) return;
    interrupted = signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143;
    const pid = active;
    if (!pid) return;
    endGroup(pid, signal);
    escalation = setTimeout(() => {
      escalation = undefined;
      endGroup(pid, "SIGKILL");
    }, 3000);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const run = async ([file, ...args]: string[], output: "prepare" | "quiet" | "command" = "prepare") => {
    if (interrupted) return interrupted;
    const child = spawn(file, args, {
      cwd, env, detached: true,
      stdio: output === "quiet" ? "ignore" : ["ignore", output === "command" ? 1 : 2, 2],
    });
    active = child.pid;
    try {
      const [code] = await once(child, "exit");
      return interrupted || (code ?? 1);
    } finally {
      if (active && !interrupted) endGroup(active, "SIGKILL");
      while (active && escalation && groupExists(active)) await delay(20);
      clearTimeout(escalation);
      active = undefined;
    }
  };
  try {
    for (const signal of signals) process.on(signal, stop);
    checkAncestors(dirname(scratch));
    mkdirSync(cwd);
    mkdirSync(temp);
    for (const args of [
      ["init", "-q"],
      ["fetch", "-q", "--depth=1", "--no-tags", "--no-recurse-submodules", root, commit],
      ["checkout", "-q", "--detach", commit],
    ]) {
      const status = await run(["git", ...args]);
      if (status) return status;
    }
    if (existsSync(join(cwd, ".gitmodules"))) {
      env.TACK_SOURCE_ORIGIN = sourceOrigin(root);
      const init = await run(["git", "--config-env=remote.origin.url=TACK_SOURCE_ORIGIN", "submodule", "init"], "quiet");
      delete env.TACK_SOURCE_ORIGIN;
      const status = init || await run(["git", "submodule", "update", "--init", "--recursive"], "quiet");
      if (status) {
        if (!interrupted) console.error("Cannot prepare submodules. Check the source origin, URLs and access.");
        return status;
      }
    }
    const runner = runnerOf(cwd);
    if (runner) {
      const flags = runner.file === "bun" ? ["--backend=copyfile", "--cache-dir", cache] : ["--install-links"];
      const status = await run([runner.file, ...runner.install, ...flags]);
      if (status) return status;
    }
    env.PATH = join(cwd, "node_modules/.bin") + delimiter + env.PATH;
    return await run(command, "command");
  } finally {
    removeTempDir(scratch);
    for (const signal of signals) process.off(signal, stop);
  }
}

const [ref, separator, ...command] = process.argv.slice(2);
if (!ref || separator !== "--" || !command.length) throw new Error("Usage: tack-verify <revision> -- <command> [args...]");
process.exitCode = await verify(ref, command);
