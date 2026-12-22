/// <reference types="node" />
import { createTempDir, removeTempDir } from "./sweep-temp-dirs.ts";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { indexEntries, sameIndexEntries, writtenTree } from "./git-index.ts";

const GATE_DIR_NAME = "agent-gate";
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
interface Repository extends GateLocation {
  common: string;
}

const located = new Map<string, { pointer: string; gate: Repository }>();

export function gateLocation(cwd: string): Repository | null {
  const pointer = gitPointer(cwd);
  const known = located.get(cwd);
  if (known && known.pointer === pointer) return known.gate;
  const gate = locateGate(cwd);
  if (gate?.root === cwd && pointer) located.set(cwd, { pointer, gate });
  return gate;
}

function gitPointer(root: string): string | null {
  const path = join(root, ".git");
  try {
    return statSync(path).isFile()
      ? readFileSync(path, "utf8").trim()
      : "gitdir: .git";
  } catch {
    return null;
  }
}

function gitDirs(root: string): { own: string; common: string } | null {
  const overrides = [
    "GIT_DIR",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
  ];
  if (overrides.some((name) => process.env[name])) return null;
  const target = /^gitdir: (.+)$/.exec(gitPointer(root) ?? "")?.[1];
  if (!target) return null;
  const own = resolve(root, target);
  const shared = join(own, "commondir");
  const common = existsSync(shared)
    ? resolve(own, readFileSync(shared, "utf8").trim())
    : own;
  return { own, common };
}

function locateGate(cwd: string): Repository | null {
  const queries = [
    ["--show-toplevel"],
    ["--git-path", GATE_DIR_NAME],
    ["--git-common-dir"],
  ];
  const ask = (query: string[]) =>
    git(["rev-parse", "--path-format=absolute", ...query], cwd);
  const lines = ask(queries.flat())?.split("\n");
  if (!lines) return null;
  const [root, dir, common] =
    lines.length === queries.length ? lines : queries.map(ask);
  return root && dir && common ? { root, dir, common } : null;
}

export function headOf(root: string): { commit: string; ref: string } | null {
  const dirs = gitDirs(root);
  const id = /^(?:[0-9a-f]{40}|[0-9a-f]{64})\n$/;
  const read = (dir: string, name: string) => {
    try {
      return readFileSync(join(dir, name), "utf8");
    } catch {
      return "";
    }
  };
  if (dirs) {
    const head = read(dirs.own, "HEAD");
    const branch = /^ref: (refs\/heads\/.+)\n$/.exec(head)?.[1];
    const value = branch ? read(dirs.common, branch) : head;
    if (id.test(value)) return { commit: value.trim(), ref: branch ?? "HEAD" };
  }
  const [, commit, ref] =
    git(
      ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD", "--"],
      root,
    )?.match(/^([0-9a-f]{40}|[0-9a-f]{64})\n(HEAD|refs\/[^\n]+)\n--$/) ?? [];
  return commit && ref ? { commit, ref } : null;
}

export const headCommitOf = (root: string): string | null =>
  headOf(root)?.commit ?? null;

const commits = new Map<string, { tree: string; parents: string[] }>();

export function commitOf(root: string, commit: string) {
  const key = `${root}\n${commit}`;
  const known = commits.get(key);
  if (known) return known;
  const [tree, ...parents] =
    git(
      ["rev-list", "-n", "1", "--no-commit-header", "--format=%T %P", commit],
      root,
    )
      ?.trim()
      .split(/\s+/) ?? [];
  if (!tree) return null;
  commits.set(key, { tree, parents });
  return { tree, parents };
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
    const dirs = gitDirs(root);
    const tracked = dirs && indexEntries(join(dirs.own, "index"));
    const added = entries;
    const trackedButIgnored = tracked?.keys().every((name) => added.has(name))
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
    const tree =
      (dirs && writtenTree(entries, join(dirs.common, "objects"))) ||
      privateGit(["write-tree", "--ignore-cache-tree"]) ||
      null;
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
