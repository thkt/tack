import { spawnSync } from "node:child_process";
import { sha256 } from "./launch-state.ts";
import { astGrepCommand } from "./proof.ts";

export type Identity = { suite?: string; name: string };
export interface Target extends Identity {
  path: string;
  id?: string;
  source?: string;
  replacement?: Identity | null;
}
type Span = { start: number; end: number };
type Node = {
  text: string;
  ruleId: string;
  range: { byteOffset: Span; start: { line: number } };
};

export const caseKey = (path: string, item: Identity) =>
  JSON.stringify([path, item.suite ?? "", item.name]);

export const destinationsOf = (path: string, targets: Target[]) => {
  const destinationKey = (item: Identity | null) => item && caseKey(path, item);
  const destinations = new Map<string, Identity | null | undefined>();
  for (const target of targets) {
    const key = caseKey(path, target);
    const prior = destinations.get(key);
    const next = target.replacement;
    if (prior === undefined) destinations.set(key, next);
    else if (
      next !== undefined &&
      destinationKey(prior) !== destinationKey(next)
    )
      return "Invalid target " + key + ": conflicting destinations";
  }
  return destinations;
};

const escapes = new Map(
  Object.entries({
    n: "\n",
    r: "\r",
    t: "\t",
    b: "\b",
    f: "\f",
    v: "\v",
    "0": "\0",
  }),
);
const literalValue = (text: string) =>
  text
    .slice(1, -1)
    .replace(
      /\\(u\{[\da-fA-F]+\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|\r\n|[\s\S])/g,
      (raw, escape: string) => {
        if (/^[\r\n\u2028\u2029]/.test(escape)) return "";
        if (escape.length === 1) return escapes.get(escape) ?? escape;
        const point = Number.parseInt(
          escape.slice(escape[1] === "{" ? 2 : 1),
          16,
        );
        return point <= 0x10ffff ? String.fromCodePoint(point) : raw;
      },
    );

const scan = (
  path: string,
  original: string,
  specs: { id: string; rule: object }[],
) => {
  const [command, ...args] = astGrepCommand();
  const language = /[jt]sx$/.test(path) ? "Tsx" : "TypeScript";
  const rules = specs
    .map((spec) => JSON.stringify({ language, ...spec }))
    .join("\n---\n");
  const result = spawnSync(
    command,
    [...args, "scan", "--inline-rules", rules, "--stdin", "--json=compact"],
    {
      input: original,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.status !== 0)
    return (
      "Cannot list correction targets for " +
      path +
      ": " +
      (result.error ?? result.stderr)
    );
  let nodes: Node[];
  try {
    nodes = JSON.parse(result.stdout);
    if (!Array.isArray(nodes)) return "Invalid target inventory: " + path;
  } catch {
    return "Cannot parse target inventory: " + path;
  }
  return nodes;
};

export const assertionImports = (path: string, original: string) => {
  const nodes = scan(path, original, [
    {
      id: "module",
      rule: {
        kind: "string",
        any: [
          { inside: { kind: "import_statement", field: "source" } },
          {
            inside: {
              kind: "arguments",
              inside: {
                kind: "call_expression",
                regex: "^(require|import)\\s*[(]",
              },
            },
          },
        ],
      },
    },
  ]);
  if (typeof nodes === "string") return nodes;
  return nodes
    .map((node) => ({
      ...node.range.byteOffset,
      name: literalValue(node.text),
    }))
    .filter(({ name }) => /^(node:)?assert(\/strict)?$/.test(name))
    .sort((a, b) => b.start - a.start);
};

interface Site extends Span {
  id: string;
  path: string;
  kind: string;
  line: number;
  suite: string | undefined;
  suitePrefix: string | undefined;
  name: string | undefined;
  prefix: string | undefined;
  operation: string;
  text: string;
  before: string;
  after: string;
}

export const sitesOf = (path: string, original: string): Site[] | string => {
  const loop = { kind: "for_in_statement", field: "right" };
  const table = {
    kind: "array",
    any: [
      { inside: loop },
      { inside: { kind: "as_expression", inside: loop } },
      {
        inside: {
          kind: "arguments",
          inside: { kind: "call_expression", regex: "^(test|it)[.]each[(]" },
        },
      },
    ],
  };
  const row = { kind: "array", inside: table };
  const nodes = scan(path, original, [
    ...[
      "call_expression",
      "expression_statement",
      "lexical_declaration",
      "variable_declarator",
      "string",
      "template_string",
      "ERROR",
    ].map((kind) => ({ id: kind, rule: { kind } })),
    { id: "row", rule: row },
    {
      id: "cell",
      rule: {
        any: ["true", "false", "number", "string", "null"].map((kind) => ({
          kind,
        })),
        inside: row,
      },
    },
  ]);
  if (typeof nodes === "string") return nodes;
  const bytes = Buffer.from(original);
  const calls = nodes
    .filter((n) => n.ruleId === "call_expression")
    .sort((a, b) => b.range.byteOffset.start - a.range.byteOffset.start);
  const tests = calls.filter((n) => /^(test|it)(?:\.\w+)*\s*\(/.test(n.text));
  const suites = calls.filter((n) => /^describe(?:\.\w+)*\s*\(/.test(n.text));
  const strings = new Map(
    nodes
      .filter((n) => n.ruleId === "string" || n.ruleId === "template_string")
      .map((n) => [n.range.byteOffset.start, n.text]),
  );
  const parseTitle = (call: Node) => {
    const head = call.text.match(/^[^(]+\(\s*/)?.[0];
    if (!head) return;
    const start = call.range.byteOffset.start + Buffer.byteLength(head);
    const literal = strings.get(start);
    if (!literal) return;
    if (literal.startsWith("`")) {
      const interpolation = literal.match(/^(?:\\[\s\S]|[^\\])*?\$\{/);
      if (interpolation)
        return {
          start,
          value: literalValue(interpolation[0].slice(0, -1)),
          separator: "+",
        };
    }
    const separator = call.text
      .slice(head.length + literal.length)
      .trimStart()[0];
    if (separator === "," || separator === "+")
      return { start, value: literalValue(literal), separator };
  };
  const titles = new Map<Node, ReturnType<typeof parseTitle>>();
  const titleOf = (call?: Node) =>
    call && titles.getOrInsertComputed(call, parseTitle);
  const declarations = new Map<number, Node>();
  for (const test of tests)
    declarations.getOrInsert(test.range.byteOffset.start, test);
  const seen = new Set<string>();
  const version = sha256(original);
  return nodes
    .flatMap(({ text, range, ruleId }) => {
      const { start, end } = range.byteOffset;
      const declaration = declarations.get(start);
      const owner =
        declaration ??
        tests.find(
          (t) =>
            t.range.byteOffset.start <= start && t.range.byteOffset.end >= end,
        );
      const enclosing = suites.filter(
        (t) => t.range.byteOffset.start < start && t.range.byteOffset.end > end,
      );
      const group = enclosing.length === 1 ? titleOf(enclosing[0]) : undefined;
      const suite = group?.separator === "," ? group.value : undefined;
      const title = titleOf(owner);
      const name = title?.separator === "," ? title.value : undefined;
      const prefix = title?.separator === "+" ? title.value : undefined;
      const string = ruleId === "string" || ruleId === "template_string";
      const rename = ruleId === "string" && start === title?.start;
      if (
        (string && !rename) ||
        (declaration &&
          ruleId === "call_expression" &&
          bytes[end] === ";".charCodeAt(0)) ||
        (!declaration &&
          tests.some(
            (t) =>
              t.range.byteOffset.start > start && t.range.byteOffset.end <= end,
          ))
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
          suitePrefix: group?.separator === "+" ? group.value : undefined,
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

export const rangesOf = (
  path: string,
  original: string,
  targets: Target[],
  saved = false,
): Site[] | string => {
  const destinations = destinationsOf(path, targets);
  if (typeof destinations === "string") return destinations;
  const sites = sitesOf(path, original);
  if (typeof sites === "string") return sites;
  const byId = new Map(sites.map((site) => [site.id, site] as const));
  const ranges = new Map<string, (typeof sites)[number]>();
  const bindings = new Set<string>();
  for (const target of targets) {
    const { name, suite, id, replacement } = target;
    const problem = (why: string) =>
      "Invalid target " + JSON.stringify([path, suite, name, id]) + ": " + why;
    const legacy = saved && id === undefined && target.source;
    const site =
      legacy && original.indexOf(legacy) === original.lastIndexOf(legacy)
        ? sites.find((s) => s.text === legacy)
        : id === undefined
          ? undefined
          : byId.get(id);
    if (!site) return problem("unknown or stale identifier");
    if (
      (site.suite !== undefined && site.suite !== suite) ||
      (site.suitePrefix && !suite?.startsWith(site.suitePrefix)) ||
      (site.name !== undefined && site.name !== name) ||
      (site.prefix && !name.startsWith(site.prefix)) ||
      site.operation !==
        (replacement === null ? "remove" : replacement ? "rename" : "replace")
    )
      return problem("case or operation mismatch");
    const key = JSON.stringify([suite ?? "", name, site.id]);
    if (bindings.has(key)) return problem("duplicate binding");
    bindings.add(key);
    if (ranges.has(site.id)) continue;
    if (ranges.values().some((r) => r.start < site.end && r.end > site.start))
      return problem("overlapping ranges");
    ranges.set(site.id, site);
  }
  return [...ranges.values()].sort((a, b) => a.start - b.start);
};
