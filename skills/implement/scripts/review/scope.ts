import { YAML } from "bun";
import { spawnSync } from "node:child_process";
import { outputOf } from "../../../_lib/repository.ts";
import { type Match, scanTree } from "../proof.ts";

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

export function hunkOf(line: string) {
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (!match) return null;
  const [, before, start, count = "1"] = match;
  return { before: Number(before), start: Number(start), count: Number(count) };
}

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
  .map((language) =>
    YAML.stringify({
      id: `function-${language}`,
      language,
      rule: { any: FUNCTION_KINDS.map((kind) => ({ kind })) },
    }),
  )
  .join("\n---\n");

const ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
};

export const pathOfHeader = (header: string): string => {
  const pair = header.slice("diff --git ".length);
  const first = pair.slice(0, (pair.length - 1) / 2);
  if (first[0] !== '"') return first.slice(2);
  return first
    .slice(3, -1)
    .replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
      code.length === 3
        ? String.fromCharCode(Number.parseInt(code, 8))
        : (ESCAPES[code] ?? code),
    );
};

const changedIn = (diff: string): Map<string, Changed> => {
  const changed = new Map<string, Changed>();
  for (const patch of diff.split(/\n(?=diff --git )/)) {
    if (!patch) continue;
    const [header, ...body] = patch.split("\n");
    if (body[0].startsWith("deleted file mode ")) continue;
    const lines: number[] = [];
    const gaps: number[] = [];
    for (const line of body) {
      const hunk = hunkOf(line);
      if (!hunk) continue;
      const { start, count } = hunk;
      if (count === 0) gaps.push(start);
      for (const offset of Array(count).keys()) lines.push(start + offset);
    }
    changed.set(pathOfHeader(header), { lines, gaps });
  }
  return changed;
};

const innermost = (functions: Match[], from: number, to: number): Lines[] => {
  const containing = functions.filter(
    ({ line, end_line }) => line <= from && end_line >= to,
  );
  return containing.filter((fn, i) => {
    const next = containing[i + 1];
    return !next || fn.byteOffset!.end <= next.byteOffset!.start;
  });
};

const mergeRanges = (ranges: Lines[]): Lines[] => {
  const merged: Lines[] = [];
  for (const { line, end_line } of ranges.sort((a, b) => a.line - b.line)) {
    const last = merged.at(-1);
    if (last && line <= last.end_line + 1)
      last.end_line = Math.max(last.end_line, end_line);
    else merged.push({ line, end_line });
  }
  return merged;
};

export const diffOf = (repo: string, base: string, tree: string) => {
  const args = [
    "-c",
    "core.quotePath=false",
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--text",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "-U0",
    base,
    tree,
  ];
  const diff = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: DIFF_BUFFER,
  });
  if (diff.error)
    return {
      failed: `Cannot read git diff from ${base} to ${tree}: ${diff.error.message}`,
    };
  if (diff.status !== 0)
    return {
      failed: `git diff from ${base} to ${tree} did not exit with 0: ${outputOf(diff)}`,
    };
  return diff.stdout;
};

export const scopeOf = async (
  repo: string,
  base: string,
  tree: string,
  scan = scanTree,
): Promise<Found> => {
  const diff = diffOf(repo, base, tree);
  if (typeof diff !== "string") return diff;
  const changed = changedIn(diff);
  const sources = [...changed.keys()].filter((path) =>
    FUNCTION_SOURCE.test(path),
  );
  const scanned =
    sources.length === 0
      ? null
      : await scan(repo, tree, FUNCTION_RULE, sources);
  if (scanned?.verdict === "unrunnable") {
    return {
      failed: `ast-grep scan of the functions in ${tree} could not run (${scanned.reason}): ${scanned.output}`,
    };
  }
  const functions = Map.groupBy(scanned?.matches ?? [], (match) => match.file);
  const scope: Scope = new Map();
  for (const [path, { lines, gaps }] of changed) {
    const own = functions.get(path) ?? [];
    own.sort((a, b) => a.byteOffset!.start - b.byteOffset!.start);
    scope.set(
      path,
      mergeRanges([
        ...lines.map((line) => ({ line, end_line: line })),
        ...lines.flatMap((line) => innermost(own, line, line)),
        ...gaps.flatMap((gap) => innermost(own, gap, gap + 1)),
      ]),
    );
  }
  return { scope };
};

function intersectsMergedRanges(ranges: Lines[], match: Match) {
  let low = 0,
    high = ranges.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (ranges[mid].end_line < match.line) low = mid + 1;
    else high = mid;
  }
  return low < ranges.length && ranges[low].line <= match.end_line;
}

export const splitByScope = (scope: Scope, matches: Match[]) => {
  const { in_scope = [], out_of_scope = [] } = Object.groupBy(
    matches,
    (match) => {
      const ranges = scope.get(match.file);
      return ranges && intersectsMergedRanges(ranges, match)
        ? "in_scope"
        : "out_of_scope";
    },
  );
  return { in_scope, out_of_scope };
};
