#!/usr/bin/env bun
/// <reference types="node" />
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { designCriteria } from "../../_lib/design.ts";

const shared = Object.fromEntries(
  Object.entries(designCriteria).map(
    ([name, { principle, condition, evidence }]) => [
      name,
      `${principle} Check the selected files for this problem. ${condition} ${evidence}`,
    ],
  ),
);

const coverage =
  "Compare guarantees under the same inputs and faults, including failure-path side effects. For each check, name a fault and the observable result that exposes it. Keep any unique failure detector even when successful cases overlap. Only propose removing a duplicate if a named survivor catches every such fault. Describe how to inject each fault and compare the checks separately.";

const lenses: Record<string, string> = {
  ...shared,
  state: `${shared.state} Also derive implicit contracts from callers, writes and tests regardless of representation (tags, counts, missing values). Draw a transition table or diagram with source, event, guard, effects and destination. Cite evidence for each candidate invariant. Contrast a reachable violation with a valid trace and distinguish hypothetical states from reachable ones.`,
  dead: `${shared.dead} ${coverage}`,
  tests: `${shared.tests} ${coverage}`,
  instructions:
    "Inventory AGENTS.md, skills and their references, Cursor rules, design documents and specifications. Measure each file in bytes (wc -c). Classify each claim separately with line evidence as restating code or types, mechanically enforceable (name the check and its coverage), or requiring human judgment. Defer uncertain claims. Never discard a mixed document based on one claim. Flag instructions repeating agent or tool defaults within these classes. Cite the verified version, effective settings, reproduction without that instruction and observed behavior. Defer if the default cannot be verified.",
  simplify:
    "Trace TypeScript from callers to observable behavior. Identify a smaller implementation or show how to omit a layer entirely. For each candidate list inputs, outputs, side effects and failure conditions to preserve. Give before/after checks for success, boundaries and failure.",
};

const [mode, ...args] = process.argv.slice(2);
const custom = mode === "--focus";
const lens = custom ? "custom" : mode;
const instruction = custom
  ? args[0]
  : Object.hasOwn(lenses, mode) && lenses[mode];
const [target, extra] = args.slice(custom ? 1 : 0);
if (
  !instruction ||
  !instruction.trim() ||
  args.includes("--focus") ||
  extra !== undefined ||
  Object.hasOwn(lenses, target)
) {
  const path_hint = Object.hasOwn(lenses, target) ? "./" + target : undefined;
  console.log(
    JSON.stringify({
      ok: false,
      path_hint,
      usage: "inspect.ts (LENS | --focus TEXT) [PATH]",
      lenses,
    }),
  );
  process.exit(2);
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const options = [
  "--no-optional-locks",
  "--literal-pathspecs",
  "-c",
  "core.fileMode=true",
  "-c",
  "core.symlinks=true",
  "-c",
  "core.ignoreCase=false",
];
const status = [
  "status",
  "--porcelain=v1",
  "-z",
  "--no-renames",
  "-uall",
  "--ignore-submodules=none",
];

function git(cwd: string, args: string[], index?: string) {
  const env = index ? { ...process.env, GIT_INDEX_FILE: index } : process.env;
  const result = spawnSync("git", [...options, ...args], {
    cwd,
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.stderr.length)
    throw new Error(result.stderr.toString() || "Git inspection failed");
  return utf8.decode(result.stdout);
}

function entries(repo: string, args: string[], index?: string) {
  return git(repo, args, index).split("\0").filter(Boolean);
}

type Exclusion = { path: string; index?: string; head?: string; flag?: string };

function inspect(): { root: string; files: string[]; excluded: Exclusion[] } {
  const override = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
  ].find((key) => process.env[key] !== undefined);
  if (override) throw new Error(`Unset ${override} before inspection`);
  process.env.GIT_NO_REPLACE_OBJECTS = "1";
  const cwd = process.cwd();
  const locations = git(cwd, [
    "rev-parse",
    "--show-toplevel",
    "--absolute-git-dir",
  ])
    .slice(0, -1)
    .split("\n");
  const [root, gitDir] =
    locations.length === 2
      ? locations
      : [
          git(cwd, ["rev-parse", "--show-toplevel"]).slice(0, -1),
          git(cwd, ["rev-parse", "--absolute-git-dir"]).slice(0, -1),
        ];
  let scope = target === undefined ? "" : relative(root, resolve(target));
  if (scope.startsWith("../")) scope = relative(root, realpathSync(target));
  if (target === "" || scope === ".." || scope.startsWith("../"))
    throw new Error("Expected a path inside the repository");
  const inScope = (path: string) =>
    !scope || path === scope || path.startsWith(scope + "/");
  const relevant = (path: string) =>
    inScope(path) || scope.startsWith(path + "/");
  const files: string[] = [];
  const temp = mkdtempSync(join(gitDir, "sweep-status-"));
  const excluded = new Map<string, Exclusion>();
  function record(path: string, state: Partial<Exclusion>) {
    if (!relevant(path)) return;
    excluded.set(path, { path, ...excluded.get(path), ...state });
  }

  function compareHead(repo: string, prefix: string) {
    const index = join(mkdtempSync(join(temp, "repo-")), "index");
    const snapshot = [
      "-c",
      "core.ignoreStat=false",
      "-c",
      "core.sparseCheckout=false",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.splitIndex=false",
    ];
    for (const entry of entries(repo, ["ls-files", "-v", "-z"])) {
      if (/^[a-zS] /.test(entry))
        record(join(prefix, entry.slice(2)), {
          flag:
            entry[0].toUpperCase() === "S"
              ? "skip-worktree"
              : "assume-unchanged",
        });
    }
    git(repo, [...snapshot, "read-tree", "HEAD"], index);
    for (const entry of entries(repo, [...snapshot, ...status], index)) {
      record(prefix || entry.slice(3), {
        head: prefix ? " M" : entry.slice(0, 2),
      });
    }
    for (const entry of entries(
      repo,
      [...snapshot, "ls-files", "--stage", "-z"],
      index,
    )) {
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
      if (!relevant(full)) continue;
      const nested = join(repo, path);
      if (!lstatSync(nested, { throwIfNoEntry: false })?.isDirectory())
        continue;
      if (existsSync(join(nested, ".git"))) compareHead(nested, full);
      else if (
        git(
          repo,
          ["ls-files", "--others", "--exclude-standard", "-z", "--", path],
          join(temp, "empty"),
        )
      ) {
        record(full, { head: " M" });
      }
    }
  }

  try {
    for (const entry of entries(root, status))
      record(entry.slice(3), { index: entry.slice(0, 2) });
    compareHead(root, "");
    function blocked(path: string): boolean {
      return path !== "." && (excluded.has(path) || blocked(dirname(path)));
    }
    if (scope && !files.length && !excluded.size)
      throw new Error("No matching Git paths");
    return {
      root,
      files: excluded.size ? files.filter((path) => !blocked(path)) : files,
      excluded: [...excluded.values()],
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  console.log(JSON.stringify({ ok: true, lens, instruction, ...inspect() }));
} catch (error) {
  console.log(
    JSON.stringify({
      ok: false,
      reason: "inspect-failed",
      detail: String(error),
    }),
  );
  process.exitCode = 1;
}
