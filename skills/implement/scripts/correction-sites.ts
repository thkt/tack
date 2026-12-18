import { spawnSync } from "node:child_process";
import { sha256 } from "./launch-state.ts";
import { astGrepCommand } from "./proof.ts";

export type Identity = { suite?: string; name: string };
export type Target = Identity & { path: string; id?: string; source?: string; replacement?: Identity | null };
type Span = { start: number; end: number };
type Node = { text: string; ruleId: string; range: { byteOffset: Span; start: { line: number } } };

export const sitesOf = (path: string, original: string) => {
  const [command, ...args] = astGrepCommand();
  const language = /[jt]sx$/.test(path) ? "Tsx" : "TypeScript";
  const rules = ["call_expression", "expression_statement", "lexical_declaration", "variable_declarator", "string", "ERROR"]
    .map((kind) => JSON.stringify({ id: kind, language, rule: { kind } }))
    .join("\n---\n");
  const result = spawnSync(command, [...args, "scan", "--inline-rules", rules, "--stdin", "--json=compact"], {
    input: original,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) return "Cannot list correction targets for " + path + ": " + (result.error ?? result.stderr);
  let nodes: Node[];
  try {
    nodes = JSON.parse(result.stdout);
    if (!Array.isArray(nodes)) return "Invalid target inventory: " + path;
  } catch {
    return "Cannot parse target inventory: " + path;
  }
  const bytes = Buffer.from(original);
  const calls = nodes
    .filter((n) => n.ruleId === "call_expression")
    .sort((a, b) => b.range.byteOffset.start - a.range.byteOffset.start);
  const tests = calls.filter((n) => /^(test|it)(?:\.\w+)*\s*\(/.test(n.text));
  const suites = calls.filter((n) => /^describe(?:\.\w+)*\s*\(/.test(n.text));
  const seen = new Set<string>();
  const version = sha256(original);
  return nodes
    .flatMap(({ text, range, ruleId }) => {
      const { start, end } = range.byteOffset;
      const owner = tests.find((t) => t.range.byteOffset.start <= start && t.range.byteOffset.end >= end);
      const declaration = tests.find((t) => t.range.byteOffset.start === start);
      const enclosing = suites.filter((t) => t.range.byteOffset.start < start && t.range.byteOffset.end > end);
      const suite = enclosing.length === 1 ? enclosing[0].text.match(/^[^(]+\(\s*(["'])(.*?)\1\s*,/)?.[2] : undefined;
      const title = (declaration ?? owner)?.text.match(/^[^(]+\(\s*(["'])(.*?)\1\s*([,+])/);
      const name = title?.[3] === "," ? title[2] : undefined;
      const prefix = title?.[3] === "+" ? title[2] : undefined;
      const rename =
        ruleId === "string" &&
        owner &&
        title &&
        start === owner.range.byteOffset.start + Buffer.byteLength(title[0].slice(0, title[0].indexOf(title[1])));
      if (
        (ruleId === "string" && !rename) ||
        (declaration && ruleId === "call_expression" && bytes[end] === ";".charCodeAt(0)) ||
        (!declaration && tests.some((t) => t.range.byteOffset.start > start && t.range.byteOffset.end <= end))
      )
        return [];
      const id = sha256(JSON.stringify([path, version, start, end]));
      if (seen.has(id)) return [];
      seen.add(id);
      const operation = declaration ? "remove" : rename ? "rename" : "replace";
      return [
        {
          id,
          path,
          start,
          end,
          kind: ruleId,
          line: range.start.line + 1,
          suite,
          name,
          prefix,
          operation,
          text,
          before: bytes.subarray(Math.max(0, start - 100), start).toString(),
          after: bytes.subarray(end, end + 100).toString(),
        },
      ];
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);
};

export const rangesOf = (path: string, original: string, targets: Target[], saved = false) => {
  const sites = sitesOf(path, original);
  if (typeof sites === "string") return sites;
  const ranges = new Map<string, (typeof sites)[number]>();
  const bindings = new Set<string>();
  for (const target of targets) {
    const { name, suite, id, replacement } = target;
    const problem = (why: string) => "Invalid target " + JSON.stringify([path, suite, name, id]) + ": " + why;
    const legacy = saved && id === undefined && target.source;
    const site =
      legacy && original.indexOf(legacy) === original.lastIndexOf(legacy)
        ? sites.find((s) => s.text === legacy)
        : sites.find((s) => s.id === id);
    if (!site) return problem("unknown or stale identifier");
    if (
      (site.suite !== undefined && site.suite !== suite) ||
      (site.name !== undefined && site.name !== name) ||
      (site.prefix && !name.startsWith(site.prefix)) ||
      site.operation !== (replacement === null ? "remove" : replacement ? "rename" : "replace")
    )
      return problem("case or operation mismatch");
    const key = JSON.stringify([suite ?? "", name, site.id]);
    if (bindings.has(key)) return problem("duplicate binding");
    bindings.add(key);
    if (ranges.has(site.id)) continue;
    if ([...ranges.values()].some((r) => r.start < site.end && r.end > site.start)) return problem("overlapping ranges");
    ranges.set(site.id, site);
  }
  return [...ranges.values()].sort((a, b) => a.start - b.start);
};
