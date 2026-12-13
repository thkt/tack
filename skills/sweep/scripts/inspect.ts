#!/usr/bin/env bun
/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const lenses: Record<string, string> = {
  async: "Find sequential waits on independent work in hot paths. Explain how concurrency would affect latency and execution order.",
  state: "Find combinations of boolean flags that represent contradictory states. Trace the transitions that can reach them.",
  modules: "Find special cases, validation, or argument derivation that leak into callers. Show how moving them into the module would change responsibilities.",
  defense: "Find redundant validation and unnecessary exception handling. Identify the input boundary, possible failure, likelihood, and added complexity.",
  dead: "Find unused code, obsolete compatibility logic, and documentation that contradicts the code. Check references and effects on stored data.",
  tests: "Find duplicate tests and tests coupled to implementation details. Before proposing deletion, name a remaining test that detects the same failure under the same conditions and explain how to break the behavior to verify it.",
  suppressions: "Find rules suppressed in at least two places. Exclude @ts-expect-error directives that test type rejection. Group by rule or cause. Propose a single fix or explain why none works. Never suggest disabling rules or excluding files.",
  races: "Trace reads and writes to shared state across await. Show an event order that violates a caller's expectations.",
};

const [mode, ...args] = process.argv.slice(2);
const custom = mode === "--focus";
const lens = custom ? "custom" : mode;
const instruction = custom ? args[0]?.trim() : Object.hasOwn(lenses, mode) && lenses[mode];
const [target, extra] = args.slice(custom ? 1 : 0);
if (!instruction || args.includes("--focus") || extra !== undefined || Object.hasOwn(lenses, target)) {
  const path_hint = Object.hasOwn(lenses, target) ? "./" + target : undefined;
  console.log(JSON.stringify({ ok: false, path_hint, usage: "inspect.ts (LENS | --focus TEXT) [PATH]", lenses }));
  process.exit(2);
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const options = ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fileMode=true", "-c", "core.symlinks=true", "-c", "core.ignoreCase=false"];
const status = ["status", "--porcelain=v1", "-z", "--no-renames", "-uall", "--ignore-submodules=none"];

function git(cwd: string, args: string[], index?: string) {
  const env = index ? { ...process.env, GIT_INDEX_FILE: index } : process.env;
  const result = spawnSync("git", [...options, ...args], { cwd, env, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.stderr.length) throw new Error(result.stderr.toString() || "Git inspection failed");
  return utf8.decode(result.stdout);
}

function entries(repo: string, args: string[], index?: string) {
  return git(repo, args, index).split("\0").filter(Boolean);
}

type Exclusion = { path: string; index?: string; head?: string; flag?: string };

function inspect() {
  const override = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"].find(key => process.env[key] !== undefined);
  if (override) throw new Error(`Unset ${override} before inspection`);
  process.env.GIT_NO_REPLACE_OBJECTS = "1";
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).slice(0, -1);
  let scope = target === undefined ? "" : relative(root, resolve(target));
  if (scope.startsWith("../")) scope = relative(root, realpathSync(target));
  if (target === "" || scope === ".." || scope.startsWith("../")) throw new Error("Expected a path inside the repository");
  const inScope = (path: string) => !scope || path === scope || path.startsWith(scope + "/");
  const files: string[] = [];
  const gitDir = git(root, ["rev-parse", "--absolute-git-dir"]).slice(0, -1);
  const temp = mkdtempSync(join(gitDir, "sweep-status-"));
  const excluded = new Map<string, Exclusion>();
  function record(path: string, state: Partial<Exclusion>) {
    if (!inScope(path) && !scope.startsWith(path + "/")) return;
    excluded.set(path, { path, ...excluded.get(path), ...state });
  }

  function compareHead(repo: string, prefix: string) {
    const index = join(mkdtempSync(join(temp, "repo-")), "index");
    const snapshot = ["-c", "core.ignoreStat=false", "-c", "core.sparseCheckout=false", "-c", "core.fsmonitor=false", "-c", "core.splitIndex=false"];
    for (const entry of entries(repo, ["ls-files", "-v", "-z"])) {
      if (/^[a-zS] /.test(entry)) record(join(prefix, entry.slice(2)), { flag: entry[0].toUpperCase() === "S" ? "skip-worktree" : "assume-unchanged" });
    }
    git(repo, [...snapshot, "read-tree", "HEAD"], index);
    for (const entry of entries(repo, [...snapshot, ...status], index)) {
      record(prefix || entry.slice(3), { head: prefix ? " M" : entry.slice(0, 2) });
    }
    for (const entry of entries(repo, [...snapshot, "ls-files", "--stage", "-z"], index)) {
      const path = entry.slice(entry.indexOf("\t") + 1);
      const full = join(prefix, path);
      if (entry.startsWith("100")) {
        if (inScope(full)) files.push(full);
        continue;
      }
      if (entry.startsWith("120000 ")) {
        record(full, { flag: "symlink" });
        continue;
      }
      const nested = join(repo, path);
      if (!lstatSync(nested, { throwIfNoEntry: false })?.isDirectory()) continue;
      if (existsSync(join(nested, ".git"))) compareHead(nested, full);
      else if (git(repo, ["ls-files", "--others", "--exclude-standard", "-z", "--", path], join(temp, "empty"))) {
        record(full, { head: " M" });
      }
    }
  }

  try {
    for (const entry of entries(root, status)) record(entry.slice(3), { index: entry.slice(0, 2) });
    compareHead(root, "");
    function blocked(path: string): boolean {
      return path !== "." && (excluded.has(path) || blocked(dirname(path)));
    }
    if (scope && !files.length && !excluded.size) throw new Error("No matching Git paths");
    return { root, files: files.filter(path => !blocked(path)), excluded: [...excluded.values()] };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  console.log(JSON.stringify({ ok: true, lens, instruction, ...inspect() }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, reason: "inspect-failed", detail: String(error) }));
  process.exitCode = 1;
}
