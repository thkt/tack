/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { outputOf } from "./launch-state.ts";
import { type Match, scanTree } from "./proof.ts";

interface Lines {
  line: number;
  end_line: number;
}

interface Changed {
  lines: number[];
  gaps: number[];
}

type Scope = Map<string, Lines[]>;

export type Found = { scope: Scope } | { failed: string };

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const DIFF_BUFFER = 256 * 1024 * 1024;
const FUNCTION_SOURCE = /\.(?:[mc]?[jt]s|[jt]sx)$/;
const FUNCTION_KINDS = [
  "function_declaration",
  "generator_function_declaration",
  "generator_function",
  "function_expression",
  "arrow_function",
  "method_definition",
];
const FUNCTION_RULE = ["TypeScript", "Tsx", "JavaScript"]
  .map((language) => `id: function-${language}\nlanguage: ${language}\nrule:\n  any:\n${FUNCTION_KINDS.map((kind) => `    - kind: ${kind}\n`).join("")}`)
  .join("---\n");

const ESCAPES: Record<string, string> = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r" };

export const pathOfHeader = (header: string): string => {
  const pair = header.slice("diff --git ".length);
  const first = pair.slice(0, (pair.length - 1) / 2);
  const unquoted = first.startsWith('"') && first.endsWith('"') ? first.slice(1, -1).replace(
    /\\([0-7]{3}|.)/g,
    (_, code: string) => code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : ESCAPES[code] ?? code,
  ) : first;
  return unquoted.replace(/^[^/]*\//, "");
};

const changedIn = (diff: string): Map<string, Changed> => {
  const changed = new Map<string, Changed>();
  let path = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      path = pathOfHeader(line);
      changed.set(path, { lines: [], gaps: [] });
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      changed.delete(path);
      continue;
    }
    const file = changed.get(path);
    const hunk = file === undefined ? null : HUNK.exec(line);
    if (hunk === null || file === undefined) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count === 0) file.gaps.push(start);
    for (let at = start; at < start + count; at += 1) file.lines.push(at);
  }
  return changed;
};

const innermost = (functions: Lines[], from: number, to: number): Lines[] => {
  const containing = functions.filter(({ line, end_line }) => line <= from && end_line >= to);
  if (containing.length === 0) return [];
  return [containing.reduce((narrowest, next) => (next.end_line - next.line < narrowest.end_line - narrowest.line ? next : narrowest))];
};

export const diffOf = (repo: string, base: string, tree: string) => {
  const args = ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "-U0", base, tree];
  return spawnSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: DIFF_BUFFER });
};

export const scopeOf = async (repo: string, base: string, tree: string): Promise<Found> => {
  const diff = diffOf(repo, base, tree);
  if (diff.status !== 0) return { failed: `git diff from ${base} to ${tree} did not exit with 0: ${outputOf(diff)}` };
  const changed = changedIn(diff.stdout);
  const sources = [...changed.keys()].filter((path) => FUNCTION_SOURCE.test(path));
  const scanned = sources.length === 0 ? null : await scanTree(repo, tree, FUNCTION_RULE, sources);
  if (scanned?.verdict === "unrunnable") {
    return { failed: `ast-grep scan of the functions in ${tree} could not run (${scanned.reason}): ${scanned.output}` };
  }
  const functions = new Map<string, Lines[]>();
  for (const match of scanned?.matches ?? []) {
    const own = functions.get(match.file);
    if (own) own.push(match);
    else functions.set(match.file, [match]);
  }
  const scope: Scope = new Map();
  for (const [path, { lines, gaps }] of changed) {
    const own = functions.get(path) ?? [];
    scope.set(path, [
      ...lines.map((line) => ({ line, end_line: line })),
      ...lines.flatMap((line) => innermost(own, line, line)),
      ...gaps.flatMap((gap) => innermost(own, gap, gap + 1)),
    ]);
  }
  return { scope };
};

export const splitByScope = (scope: Scope, matches: Match[]) => {
  const in_scope: Match[] = [];
  const out_of_scope: Match[] = [];
  for (const match of matches) {
    const lines = scope.get(match.file) ?? [];
    if (lines.some(({ line, end_line }) => line <= match.end_line && match.line <= end_line)) in_scope.push(match);
    else out_of_scope.push(match);
  }
  return { in_scope, out_of_scope };
};
