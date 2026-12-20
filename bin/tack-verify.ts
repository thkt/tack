#!/usr/bin/env bun
/// <reference types="node" />
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { runnerOf } from "../skills/_lib/repository.ts";
import { createTempDir, removeTempDir } from "../skills/_lib/sweep-temp-dirs.ts";
import { endGroup } from "../skills/implement/scripts/command-group.ts";

async function verify(ref: string, command: string[]) {
  const resolve = (...args: string[]) => execFileSync("git", ["rev-parse", ...args], { encoding: "utf8" }).trimEnd();
  const root = resolve("--show-toplevel");
  const commit = resolve("--verify", "--end-of-options", ref + "^{commit}");
  const scratch = createTempDir("tack-verify-", tmpdir());
  const cwd = join(scratch, "repo");
  const temp = join(scratch, "tmp");
  const paths = (process.env.PATH ?? "").split(delimiter).filter(dir => !dir.includes("node_modules/"));
  if (process.versions.bun) paths.unshift(dirname(process.execPath));
  const env: NodeJS.ProcessEnv = {
    ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, PWD: cwd, PATH: paths.join(delimiter),
  };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "NODE_PATH", "INIT_CWD", "npm_config_local_prefix"]) delete env[key];

  let interrupted = 0;
  let active: number | undefined;
  const stop = (signal: NodeJS.Signals) => {
    interrupted = signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143;
    if (active) endGroup(active, "SIGKILL");
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const run = async ([file, ...args]: string[], show = false) => {
    if (interrupted) return interrupted;
    const child = spawn(file, args, { cwd, env, detached: true, stdio: ["ignore", show ? 1 : 2, 2] });
    active = child.pid;
    try {
      const [code] = await once(child, "exit");
      return interrupted || (code ?? 1);
    } finally {
      if (active) endGroup(active, "SIGKILL");
      active = undefined;
    }
  };
  try {
    for (const signal of signals) process.on(signal, stop);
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
      const status = await run(["git", "submodule", "update", "--init", "--recursive"]);
      if (status) return status;
    }
    const runner = runnerOf(cwd);
    if (runner) {
      const status = await run([runner.file, ...runner.install, runner.file === "bun" ? "--backend=copyfile" : "--install-links"]);
      if (status) return status;
    }
    env.PATH = join(cwd, "node_modules/.bin") + delimiter + env.PATH;
    return await run(command, true);
  } finally {
    removeTempDir(scratch);
    for (const signal of signals) process.off(signal, stop);
  }
}

const [ref, separator, ...command] = process.argv.slice(2);
if (!ref || separator !== "--" || !command.length) throw new Error("Usage: tack-verify <revision> -- <command> [args...]");
process.exitCode = await verify(ref, command);
