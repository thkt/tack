/// <reference types="node" />
import { createTempDir, removeTempDir } from "./sweep-temp-dirs.ts";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const GATE_DIR_NAME = "agent-gate";
export const LAUNCH_FILE = "launch.json";

export function git(args: string[], cwd: string, env?: NodeJS.ProcessEnv, input?: string): string | null {
  const result = spawnSync("git", args, { cwd, env, input, encoding: "utf8" });
  return result.status === 0 ? result.stdout.replace(/\n$/, "") : null;
}

export interface GateLocation {
  root: string;
  dir: string;
}

export function gateLocation(cwd: string): GateLocation | null {
  const path = ["--path-format=absolute", "--git-path", GATE_DIR_NAME];
  const lines = git(["rev-parse", "--show-toplevel", ...path], cwd)?.split("\n");
  if (!lines) return null;
  const [root, dir] = lines.length === 2 ? lines :
    [git(["rev-parse", "--show-toplevel"], cwd), git(["rev-parse", ...path], cwd)];
  return root && dir ? { root, dir } : null;
}

export const changedFiles = (root: string, before: string, after: string | null) =>
  after === null ? null : git(["diff", "--no-renames", "--name-only", "-z", before, after, "--"], root)?.split("\0").filter(Boolean) ?? null;

export function treeHash(root: string): string | null {
  const scratch = createTempDir("done-gate-index-");
  try {
    const trackedButIgnored = git(["ls-files", "-z", "-ci", "--exclude-standard"], root);
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, "index") };
    if (trackedButIgnored === null || git(["add", "-A"], root, env) === null) return null;
    if (trackedButIgnored && git(["update-index", "--add", "--remove", "-z", "--stdin"], root, env, trackedButIgnored) === null) return null;
    return git(["write-tree"], root, env) || null;
  } finally {
    removeTempDir(scratch);
  }
}

export function readJson(path: string, invalid?: null): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : invalid;
  }
}
