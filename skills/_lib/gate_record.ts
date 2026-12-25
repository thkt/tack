/// <reference types="node" />
import { createTempDir, removeTempDir } from "./sweep-temp-dirs.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { indexEntries, sameIndexEntries } from "./git-index.ts";

const GATE_DIR_NAME = "agent-gate";
export const LAUNCH_FILE = "launch.json";

export interface WorkflowCounters {
  git_count: number;
  git_ms: number;
  mapping_reused: number;
  check_reused: number;
}
export const flowCounters = new AsyncLocalStorage<WorkflowCounters>();

export function git(
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
  input?: string,
): string | null {
  const timing = flowCounters.getStore();
  const start = timing ? performance.now() : 0;
  const result = spawnSync("git", args, { cwd, env, input, encoding: "utf8" });
  if (timing) {
    timing.git_count++;
    timing.git_ms += performance.now() - start;
  }
  return result.status === 0 ? result.stdout.replace(/\n$/, "") : null;
}

export interface GateLocation {
  root: string;
  dir: string;
}

export function gateLocation(cwd: string): GateLocation | null {
  return gitLocation(cwd, "--git-path", GATE_DIR_NAME);
}

export function gitLocation(
  cwd: string,
  ...args: ["--git-common-dir"] | ["--git-path", string]
): GateLocation | null {
  const path = ["--path-format=absolute", ...args];
  const lines = git(["rev-parse", "--show-toplevel", ...path], cwd)?.split(
    "\n",
  );
  if (!lines || lines.length < 2) return null;
  const [root, dir] =
    lines.length === 2
      ? lines
      : [
          git(["rev-parse", "--show-toplevel"], cwd),
          git(["rev-parse", ...path], cwd),
        ];
  return root && dir ? { root, dir } : null;
}

function coversTrackedPaths(root: string, entries: Map<string, string>) {
  if (
    ["GIT_DIR", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"].some(
      (name) => process.env[name] !== undefined,
    )
  )
    return false;
  let index: string;
  try {
    let dir = join(root, ".git");
    const dot = lstatSync(dir);
    if (dot.isFile() && dot.size <= 4096) {
      const link = readFileSync(dir, "utf8");
      const target = /^gitdir: (\/.+\/worktrees\/[^/\r\n]+)\n$/.exec(link)?.[1];
      if (!target || target.includes("\ufffd")) return false;
      dir = target;
    } else if (!dot.isDirectory()) return false;
    index = `${dir}/index`;
    const stat = lstatSync(index);
    if (!stat.isFile() || stat.size > 1024 * 1024) return false;
  } catch {
    return false;
  }
  const tracked = indexEntries(index);
  if (!tracked || tracked.size > entries.size) return false;
  for (const name of tracked.keys()) if (!entries.has(name)) return false;
  return true;
}

export function treeHash(root: string, paths?: string[]): string | null {
  const scratch = createTempDir("done-gate-index-");
  try {
    const index = join(scratch, "index");
    const env = {
      ...process.env,
      GIT_INDEX_FILE: index,
      GIT_INDEX_VERSION: "2",
    };
    const privateGit = (args: string[], input?: string) =>
      git(
        [
          "-c",
          "index.skipHash=false",
          "-c",
          "core.splitIndex=false",
          "-c",
          "index.sparse=false",
          ...args,
        ],
        root,
        env,
        input,
      );
    if (privateGit(["add", "-A"]) === null) return null;
    let entries = indexEntries(index);
    if (!entries) {
      if (
        existsSync(index) ||
        privateGit(["read-tree", "--empty"]) === null ||
        indexEntries(index)?.size !== 0 ||
        privateGit(["add", "-A"]) === null
      )
        return null;
      entries = indexEntries(index);
      if (entries?.size !== 0) return null;
    }
    const trackedButIgnored = coversTrackedPaths(root, entries)
      ? ""
      : git(["ls-files", "-z", "-ci", "--exclude-standard"], root);
    if (trackedButIgnored === null) return null;
    if (trackedButIgnored) {
      if (
        privateGit(
          ["update-index", "--add", "--remove", "-z", "--stdin"],
          trackedButIgnored,
        ) === null
      )
        return null;
      const updated = indexEntries(index);
      const ignored = new Set(
        trackedButIgnored
          .split("\0")
          .filter(Boolean)
          .map((path) => Buffer.from(path).toHex()),
      );
      if (!sameIndexEntries(entries, updated, ignored)) return null;
      entries = updated!;
    }
    const tree = privateGit(["write-tree", "--ignore-cache-tree"]) || null;
    return tree && sameIndexEntries(entries, indexEntries(index, paths))
      ? tree
      : null;
  } finally {
    removeTempDir(scratch);
  }
}

export function readJson(path: string, invalid?: null): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? undefined
      : invalid;
  }
}
