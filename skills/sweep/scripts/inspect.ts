#!/usr/bin/env bun
/// <reference types="node" />
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

declare const Bun: {
  Transpiler: new (options: { loader: "ts" | "tsx" }) => {
    scan(source: string): { imports: { path: string }[]; exports: string[] };
  };
};

const inlineModuleLimit = 32;
const lenses = [
  "async",
  "state",
  "modules",
  "defense",
  "dead",
  "tests",
  "suppressions",
  "races",
  "instructions",
  "simplify",
];
const [mode, ...args] = process.argv.slice(2);
const custom = mode === "--focus";
const lens = custom ? "custom" : mode;
const focus = custom ? args.shift() : undefined;
const details = lens === "simplify" && args[0] === "--details";
if (details) args.shift();
const submodules = args[0] === "--submodules";
if (submodules) args.shift();
const [target, extra] = args;
const path_hint =
  lenses.includes(target) || target?.startsWith("--")
    ? "./" + target
    : undefined;
if (
  (custom ? !focus?.trim() || focus === "--focus" : !lenses.includes(mode)) ||
  extra !== undefined ||
  path_hint
) {
  console.log(
    JSON.stringify({
      ok: false,
      path_hint,
      usage: "inspect.ts (LENS | --focus TEXT) [--submodules] [PATH]",
      simplify: "inspect.ts simplify [--details] [--submodules] [PATH]",
      lenses,
    }),
  );
  process.exit(2);
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const options = [
  "--no-optional-locks",
  "--no-literal-pathspecs",
  "-c",
  "core.fileMode=true",
  "-c",
  "core.symlinks=true",
  "-c",
  "core.ignoreCase=false",
];
const status = ["status", "--porcelain=v1", "-z", "--no-renames", "-uall"];

function git(cwd: string, args: string[], index?: string) {
  const env = index ? { ...process.env, GIT_INDEX_FILE: index } : process.env;
  const result = spawnSync("git", [...options, ...args], {
    cwd,
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.stderr.length)
    throw new Error(result.stderr.toString() || "git-failed");
  return utf8.decode(result.stdout);
}

function entries(repo: string, args: string[], index?: string) {
  return git(repo, args, index).split("\0").filter(Boolean);
}

type Exclusion = { path: string; index?: string; head?: string; flag?: string };

function inspect() {
  const override = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
  ].find((key) => process.env[key] !== undefined);
  if (override) throw new Error(`git-override ${override}`);
  process.env.GIT_NO_REPLACE_OBJECTS = "1";
  const cwd = process.cwd();
  const locations = git(cwd, [
    "rev-parse",
    "--show-toplevel",
    "--absolute-git-dir",
    "HEAD",
  ])
    .slice(0, -1)
    .split("\n");
  const [root, gitDir, commit] =
    locations.length === 3
      ? locations
      : [
          git(cwd, ["rev-parse", "--show-toplevel"]).slice(0, -1),
          git(cwd, ["rev-parse", "--absolute-git-dir"]).slice(0, -1),
          locations.at(-1)!,
        ];
  let scope = target === undefined ? "" : relative(root, resolve(target));
  if (scope.startsWith("../")) scope = relative(root, realpathSync(target));
  if (target === "" || scope === ".." || scope.startsWith("../"))
    throw new Error("invalid-scope");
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
    let pathspec = prefix ? "" : scope;
    for (const entry of entries(repo, ["ls-files", "-v", "-z"])) {
      const path = entry.slice(2);
      if (pathspec.startsWith(path + "/")) pathspec = path;
      if (/^[a-zS] /.test(entry))
        record(join(prefix, path), {
          flag:
            entry[0].toUpperCase() === "S"
              ? "skip-worktree"
              : "assume-unchanged",
        });
    }
    git(repo, [...snapshot, "read-tree", prefix ? "HEAD" : commit], index);
    const nestedPaths: string[] = [];
    const omitted: string[] = [];

    for (const entry of entries(
      repo,
      [...snapshot, "ls-files", "--stage", "-z"],
      index,
    )) {
      const path = entry.slice(entry.indexOf("\t") + 1);
      if (pathspec.startsWith(path + "/")) pathspec = path;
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
      const explicit = scope === full || scope.startsWith(full + "/");
      if (!submodules && !explicit) {
        record(full, { flag: "submodule" });
        omitted.push(":(exclude,literal)" + path);
      } else nestedPaths.push(path);
    }
    const query = [
      ...status,
      nestedPaths.length || submodules
        ? "--ignore-submodules=none"
        : "--ignore-submodules=all",
      "--",
      ...(pathspec ? [":(literal)" + pathspec] : []),
      ...omitted,
    ];
    if (!prefix)
      for (const entry of entries(repo, query))
        record(entry.slice(3), { index: entry.slice(0, 2) });
    for (const entry of entries(repo, [...snapshot, ...query], index)) {
      record(prefix || entry.slice(3), {
        head: prefix ? " M" : entry.slice(0, 2),
      });
    }
    for (const path of nestedPaths) {
      const full = join(prefix, path);
      const nested = join(repo, path);
      if (!lstatSync(nested, { throwIfNoEntry: false })?.isDirectory()) {
        record(full, { flag: "unavailable" });
        continue;
      }
      if (existsSync(join(nested, ".git"))) compareHead(nested, full);
      else {
        record(full, { flag: "uninitialized" });
        if (
          git(
            repo,
            [
              "ls-files",
              "--others",
              "--exclude-standard",
              "-z",
              "--",
              ":(literal)" + path,
            ],
            join(temp, "empty"),
          )
        ) {
          record(full, { head: " M" });
        }
      }
    }
  }

  try {
    compareHead(root, "");
    function blocked(path: string): boolean {
      return path !== "." && (excluded.has(path) || blocked(dirname(path)));
    }
    if (scope && !files.length && !excluded.size)
      throw new Error("no-matching-paths");
    return {
      root,
      commit,
      scope: scope || ".",
      files: excluded.size ? files.filter((path) => !blocked(path)) : files,
      excluded: [...excluded.values()],
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function inventory({ root, files }: ReturnType<typeof inspect>) {
  if (lens === "instructions") {
    const documents = files.filter((path) =>
      /\.(?:md|mdx|mdc|markdown|rst|adoc|txt)$|(?:^|\/)\.cursorrules$/i.test(
        path,
      ),
    );
    return {
      documents: documents.map((path) => ({
        path,
        bytes: lstatSync(join(root, path)).size,
      })),
    };
  }
  if (lens === "simplify") {
    const isModule = (path: string) => /\.(?:[cm]?ts|tsx)$/i.test(path);
    const modules = files.filter(isModule);
    if (!details && modules.length > inlineModuleLimit) {
      const groups = Object.groupBy(modules, (path) => dirname(path));
      return {
        module_counts: Object.fromEntries(
          Object.entries(groups).map(([dir, paths]) => [dir, paths!.length]),
        ),
      };
    }
    const ts = new Bun.Transpiler({ loader: "ts" });
    const tsx = new Bun.Transpiler({ loader: "tsx" });

    return {
      files: files.filter((path) => !isModule(path)),
      modules: modules.map((path) => {
        const source = readFileSync(join(root, path), "utf8");
        const parser = /\.tsx$/i.test(path) ? tsx : ts;
        try {
          const result = parser.scan(source);
          return {
            path,
            imports: result.imports.map((entry) => entry.path),
            exports: result.exports,
          };
        } catch {
          return { path, error: "parse-failed" };
        }
      }),
    };
  }
}

try {
  const scope = inspect();
  console.log(
    JSON.stringify({
      ok: true,
      lens,
      focus,
      ...scope,
      ...inventory(scope),
    }),
  );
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
