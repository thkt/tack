import { Transpiler } from "bun";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempDisposableSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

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
const help = mode === "--help" && args.length === 0;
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
      ok: help,
      path_hint,
      usage: "inspect.ts (LENS | --focus TEXT) [--submodules] [PATH]",
      simplify: "inspect.ts simplify [--details] [--submodules] [PATH]",
      lenses,
    }),
  );
  process.exit(help ? 0 : 2);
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
const status = ["status", "--porcelain=v1", "-z", "--no-renames", "-uall"];

function git(cwd: string, args: string[], index?: string) {
  const result = spawnSync("git", [...options, ...args], {
    cwd,
    env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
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

function checkout() {
  const override = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
  ].find((key) => process.env[key] !== undefined);
  if (override) throw new Error(`git-override ${override}`);
  process.env.GIT_NO_REPLACE_OBJECTS = "1";
  const revParse = (...args: string[]) =>
    git(process.cwd(), ["rev-parse", ...args]).slice(0, -1);
  const locations = revParse(
    "--show-toplevel",
    "--absolute-git-dir",
    "HEAD",
  ).split("\n");
  const [root, gitDir] =
    locations.length === 3
      ? locations
      : [revParse("--show-toplevel"), revParse("--absolute-git-dir")];
  const path = target === undefined ? "" : relative(root, resolve(target));
  const scope = path.startsWith("../")
    ? relative(root, realpathSync(target))
    : path;
  if (target === "" || scope === ".." || scope.startsWith("../"))
    throw new Error("invalid-scope");
  return { root, gitDir, commit: locations.at(-1)!, scope };
}

function inspect() {
  const { root, gitDir, commit, scope } = checkout();
  const inScope = (path: string) =>
    !scope || path === scope || path.startsWith(scope + "/");
  const ancestor = (path: string) => scope.startsWith(path + "/");
  const relevant = (path: string) => inScope(path) || ancestor(path);
  const files: string[] = [];
  using temp = mkdtempDisposableSync(join(gitDir, "sweep-status-"));
  const excluded = new Map<string, Exclusion>();
  function record(path: string, state: Partial<Exclusion>) {
    if (!relevant(path)) return;
    excluded.set(path, { path, ...excluded.get(path), ...state });
  }

  function compareHead(repo: string, prefix: string) {
    const index = join(mkdtempSync(join(temp.path, "repo-")), "index");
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
      const regularFile = entry.startsWith("100");
      if (regularFile && inScope(full)) files.push(full);
      if (regularFile) continue;
      if (entry.startsWith("120000 ")) {
        record(full, { flag: "symlink" });
        continue;
      }
      if (!relevant(full)) continue;
      if (!submodules && scope !== full && !ancestor(full)) {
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
    if (prefix) {
      if (git(repo, [...snapshot, ...query], index))
        record(prefix, { head: " M" });
    } else {
      for (const entry of entries(repo, query))
        record(entry.slice(3), { index: entry.slice(0, 2) });
      for (const entry of entries(repo, [...snapshot, ...query], index))
        record(entry.slice(3), { head: entry.slice(0, 2) });
    }
    for (const path of nestedPaths) {
      const full = join(prefix, path);
      const nested = join(repo, path);
      if (!lstatSync(nested, { throwIfNoEntry: false })?.isDirectory()) {
        record(full, { flag: "unavailable" });
        continue;
      }
      if (existsSync(join(nested, ".git"))) {
        compareHead(nested, full);
        continue;
      }
      record(full, { flag: "uninitialized" });
      const untracked = git(
        repo,
        [
          "ls-files",
          "--others",
          "--exclude-standard",
          "-z",
          "--",
          ":(literal)" + path,
        ],
        join(temp.path, "empty"),
      );
      if (untracked) record(full, { head: " M" });
    }
  }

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
}

function inventory({ root, files }: ReturnType<typeof inspect>) {
  if (lens === "instructions") {
    return {
      documents: files
        .filter((path) =>
          /\.(?:md|mdx|mdc|markdown|rst|adoc|txt)$|(?:^|\/)\.cursorrules$/i.test(
            path,
          ),
        )
        .map((path) => ({
          path,
          bytes: lstatSync(join(root, path)).size,
        })),
    };
  }
  if (lens !== "simplify") return;
  const { modules = [], other = [] } = Object.groupBy(files, (path) =>
    /\.(?:[cm]?ts|tsx)$/i.test(path) ? "modules" : "other",
  );
  if (!details && modules.length > inlineModuleLimit) {
    const module_counts = modules.reduce<Record<string, number>>(
      (counts, path) => {
        const dir = dirname(path);
        counts[dir] = (counts[dir] ?? 0) + 1;
        return counts;
      },
      Object.create(null),
    );
    return { module_counts };
  }
  const ts = new Transpiler({ loader: "ts" });
  const tsx = new Transpiler({ loader: "tsx" });

  return {
    files: other,
    modules: modules.map((path) => {
      const source = readFileSync(join(root, path), "utf8");
      const parser = /\.tsx$/i.test(path) ? tsx : ts;
      try {
        const { imports, exports } = parser.scan(source);
        return {
          path,
          imports: imports.map((entry) => entry.path),
          exports,
        };
      } catch {
        return { path, error: "parse-failed" };
      }
    }),
  };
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
