/// <reference types="node" />
import { createTempDir, removeTempDir } from "./sweep-temp-dirs.ts";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const GATE_DIR_NAME = "agent-gate";
export const LAUNCH_FILE = "launch.json";

export function git(args: string[], cwd: string, env?: NodeJS.ProcessEnv, input?: string): string | null {
  const result = spawnSync("git", args, { cwd, env, input, encoding: "utf8" });
  if (result.status !== 0) {
    return null;
  }
  return result.stdout.replace(/\n$/, "");
}

export interface GateLocation {
  root: string;
  dir: string;
}

export function gateLocation(cwd: string): GateLocation | null {
  const root = git(["rev-parse", "--show-toplevel"], cwd);
  if (!root) {
    return null;
  }
  const dir = git(["rev-parse", "--path-format=absolute", "--git-path", GATE_DIR_NAME], cwd);
  if (!dir) {
    return null;
  }
  return { root, dir };
}

export function treeHash(root: string): string | null {
  const scratch = createTempDir("done-gate-index-");
  try {
    const trackedButIgnored = git(["ls-files", "-z", "-ci", "--exclude-standard"], root);
    if (trackedButIgnored === null) {
      return null;
    }
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, "index") };
    if (git(["add", "-A"], root, env) === null) {
      return null;
    }
    if (
      trackedButIgnored.length > 0 &&
      git(["update-index", "--add", "--remove", "-z", "--stdin"], root, env, trackedButIgnored) === null
    ) {
      return null;
    }
    return git(["write-tree"], root, env) || null;
  } finally {
    removeTempDir(scratch);
  }
}

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}
