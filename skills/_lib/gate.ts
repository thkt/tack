import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { indexEntries, sameIndexEntries } from "./git-index.ts";
import { createTempDir, removeTempDir } from "./sweep-temp-dirs.ts";

const INDEX_CONFIG = [
  "-c",
  "index.skipHash=false",
  "-c",
  "core.splitIndex=false",
  "-c",
  "index.sparse=false",
];
export const LAUNCH_FILE = "launch.json";

export function git(
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
  input?: string,
): string | null {
  const result = spawnSync("git", args, { cwd, env, input, encoding: "utf8" });
  return result.status === 0 ? result.stdout.replace(/\n$/, "") : null;
}

export interface GateLocation {
  root: string;
  dir: string;
}

export function gateLocation(cwd: string): GateLocation | null {
  return gitLocation(cwd, "--git-path", "agent-gate");
}

export function gitLocation(
  cwd: string,
  ...args: ["--git-common-dir"] | ["--git-path", string]
): GateLocation | null {
  const path = ["--path-format=absolute", ...args];
  const resolve = (...flags: string[]) => git(["rev-parse", ...flags], cwd);
  const lines = resolve("--show-toplevel", ...path)?.split("\n");
  if (!lines || lines.length < 2) return null;
  const [root, dir] =
    lines.length === 2 ? lines : [resolve("--show-toplevel"), resolve(...path)];
  return root && dir ? { root, dir } : null;
}

function gitDirectory(root: string) {
  const dot = join(root, ".git");
  const stat = lstatSync(dot);
  if (stat.isDirectory()) return dot;
  if (!stat.isFile() || stat.size > 4096) return null;
  const link = readFileSync(dot, "utf8");
  const target = /^gitdir: (\/.+\/worktrees\/[^/\r\n]+)\n$/.exec(link)?.[1];
  return target && !target.includes("\ufffd") ? target : null;
}

function localIndexEntries(root: string) {
  try {
    const dir = gitDirectory(root);
    if (!dir) return null;
    const index = `${dir}/index`;
    const stat = lstatSync(index);
    return stat.isFile() && stat.size <= 1024 * 1024
      ? indexEntries(index)
      : null;
  } catch {
    return null;
  }
}

function coversTrackedPaths(root: string, entries: Map<string, string>) {
  if (
    ["GIT_DIR", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"].some(
      (name) => process.env[name] !== undefined,
    )
  )
    return false;
  const tracked = localIndexEntries(root);
  if (!tracked || tracked.size > entries.size) return false;
  return tracked.keys().every((name) => entries.has(name));
}

type IndexGit = (args: string[], input?: string) => string | null;

function stageWorktree(index: string, run: IndexGit) {
  if (run(["add", "-A"]) === null) return null;
  const entries = indexEntries(index);
  if (entries || existsSync(index)) return entries;

  if (run(["read-tree", "--empty"]) === null || indexEntries(index)?.size !== 0)
    return null;
  if (run(["add", "-A"]) === null) return null;
  const empty = indexEntries(index);
  return empty?.size === 0 ? empty : null;
}

function stageTrackedFiles(root: string, index: string, run: IndexGit) {
  const entries = stageWorktree(index, run);
  if (!entries || coversTrackedPaths(root, entries)) return entries;

  const ignored = git(["ls-files", "-z", "-ci", "--exclude-standard"], root);
  if (ignored === null) return null;
  if (!ignored) return entries;
  if (
    run(["update-index", "--add", "--remove", "-z", "--stdin"], ignored) ===
    null
  )
    return null;

  const excluded = new Set(
    ignored
      .split("\0")
      .filter(Boolean)
      .map((path) => Buffer.from(path).toHex()),
  );
  const updated = indexEntries(index);
  return sameIndexEntries(entries, updated, excluded) ? updated : null;
}

function inspectTree(
  root: string,
  paths: string[] | undefined,
  command: string[],
) {
  const scratch = createTempDir("done-gate-index-");
  try {
    const index = join(scratch, "index");
    const env = {
      ...process.env,
      GIT_INDEX_FILE: index,
      GIT_INDEX_VERSION: "2",
    };
    const run: IndexGit = (args, input) =>
      git([...INDEX_CONFIG, ...args], root, env, input);
    const entries = stageTrackedFiles(root, index, run);
    if (!entries) return null;
    const result = run(command);
    return result !== null &&
      sameIndexEntries(entries, indexEntries(index, paths))
      ? result
      : null;
  } finally {
    removeTempDir(scratch);
  }
}

export function treeHash(root: string, paths?: string[]) {
  return (
    inspectTree(root, paths, ["write-tree", "--ignore-cache-tree"]) || null
  );
}

export const isGitOid = (value: string) =>
  (value.length === 40 || value.length === 64) && /^[a-f0-9]+$/.test(value);

export function treeMatches(root: string, expected: string, paths?: string[]) {
  return (
    isGitOid(expected) &&
    inspectTree(root, paths, [
      "--no-replace-objects",
      "diff-index",
      "--cached",
      "--quiet",
      "--no-ext-diff",
      "--no-renames",
      "--ignore-submodules=none",
      expected,
      "--",
    ]) === ""
  );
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
