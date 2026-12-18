/// <reference types="node" />
import { createTempDir, removeTempDir } from "./sweep-temp-dirs.ts";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { indexEntries, sameIndexEntries } from "./git-index.ts";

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

export function treeHash(root: string): string | null {
  const scratch = createTempDir("done-gate-index-");
  try {
    const trackedButIgnored = git(["ls-files", "-z", "-ci", "--exclude-standard"], root);
    const index = join(scratch, "index");
    const count = Number(process.env.GIT_CONFIG_COUNT ?? 0);
    if (!Number.isSafeInteger(count) || count < 0) return null;
    const env = { ...process.env, GIT_INDEX_FILE: index, GIT_INDEX_VERSION: "2", GIT_CONFIG_COUNT: String(count + 3),
      ["GIT_CONFIG_KEY_" + count]: "index.skipHash", ["GIT_CONFIG_VALUE_" + count]: "false",
      ["GIT_CONFIG_KEY_" + (count + 1)]: "core.splitIndex", ["GIT_CONFIG_VALUE_" + (count + 1)]: "false",
      ["GIT_CONFIG_KEY_" + (count + 2)]: "index.sparse", ["GIT_CONFIG_VALUE_" + (count + 2)]: "false" };
    if (trackedButIgnored === null || git(["read-tree", "--empty"], root, env) === null ||
        indexEntries(index)?.size !== 0 || git(["add", "-A"], root, env) === null) return null;
    let entries = indexEntries(index);
    if (!entries) return null;
    if (trackedButIgnored) {
      if (git(["update-index", "--add", "--remove", "-z", "--stdin"], root, env, trackedButIgnored) === null) return null;
      const updated = indexEntries(index);
      const ignored = new Set(trackedButIgnored.split("\0").filter(Boolean).map(path => Buffer.from(path).toString("hex")));
      if (!sameIndexEntries(entries, updated, ignored)) return null;
      entries = updated!;
    }
    const tree = git(["write-tree", "--ignore-cache-tree"], root, env) || null;
    return tree && sameIndexEntries(entries, indexEntries(index)) ? tree : null;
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
