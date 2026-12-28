import { JSON5 } from "bun";
import { spawnSync } from "node:child_process";
import { sha256 } from "../launch-state.ts";
import { astGrepCommand } from "../proof.ts";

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
  range: { byteOffset: Span };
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

const scanLiteral = (text: string) => {
  const head = text.startsWith("`") && text.match(/^(?:\\[\s\S]|[^\\])*?\$\{/);
  const body = head ? head[0].slice(1, -2) : text.slice(1, -1);
  const value = body
    .replace(/\r\n?/g, "\n")
    .replace(
      /\\(?:u\{([\da-fA-F]+)\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|([0-3][0-7]{0,2}|[4-7][0-7]?|[89])|[^ux])/gu,
      (escape, hex, digits) => {
        if (digits)
          return digits === "8" || digits === "9"
            ? digits
            : String.fromCharCode(Number.parseInt(digits, 8));
        if (!hex) return JSON5.parse('"' + escape + '"') as string;
        const point = Number.parseInt(hex, 16);
        return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
      },
    );
  return { value, interpolated: !!head };
};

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
  try {
    const nodes: Node[] = JSON.parse(result.stdout);
    return Array.isArray(nodes) ? nodes : "Invalid target inventory: " + path;
  } catch {
    return "Cannot parse target inventory: " + path;
  }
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
      name: scanLiteral(node.text).value,
    }))
    .filter(({ name }) => /^(node:)?assert(\/strict)?$/.test(name))
    .sort((a, b) => b.start - a.start);
};

export interface Site extends Span {
  id: string;
  kind: string;
  suite: string | undefined;
  suitePrefix: string | undefined;
  name: string | undefined;
  prefix: string | undefined;
  operation: string;
  text: string;
}

const sitesOf = (path: string, original: string): Site[] | string => {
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
  const trivia = /^(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*/;
  const skipTrivia = (text: string, offset: number) =>
    offset + trivia.exec(text.slice(offset))![0].length;
  const strings = new Map(
    nodes
      .filter((n) => n.ruleId === "string" || n.ruleId === "template_string")
      .map((n) => [n.range.byteOffset.start, n.text]),
  );
  const parseTitle = ({ text, range }: Node) => {
    const offset = skipTrivia(text, text.indexOf("(") + 1);
    const start =
      range.byteOffset.start + Buffer.byteLength(text.slice(0, offset));
    const literal = strings.get(start);
    if (!literal) return;
    const { value, interpolated } = scanLiteral(literal);
    const next = text[skipTrivia(text, offset + literal.length)];
    if (interpolated || next === "+") return { start, prefix: value };
    if (next === ",") return { start, name: value };
  };
  const calls = nodes
    .filter((n) => n.ruleId === "call_expression")
    .sort((a, b) => b.range.byteOffset.start - a.range.byteOffset.start);
  const named = (pattern: RegExp) =>
    calls
      .filter((n) => pattern.test(n.text))
      .map((n) => ({ range: n.range, title: parseTitle(n) }));
  const tests = named(/^(test|it)(?:\.\w+)*\s*\(/);
  const suites = named(/^describe(?:\.\w+)*\s*\(/);
  const declarations = new Map<number, (typeof tests)[number]>();
  for (const test of tests)
    declarations.getOrInsert(test.range.byteOffset.start, test);
  const seen = new Set<string>();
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
      const group = enclosing.length === 1 ? enclosing[0].title : undefined;
      const title = owner?.title;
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
      const id = start + ":" + end;
      if (seen.has(id)) return [];
      seen.add(id);
      const operation = declaration ? "remove" : rename ? "rename" : "replace";
      return [
        {
          id,
          start,
          end,
          kind: ruleId,
          suite: group?.name,
          suitePrefix: group?.prefix,
          name: title?.name,
          prefix: title?.prefix,
          operation,
          text,
        },
      ];
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);
};

export const rangesOf = (
  path: string,
  original: string,
  targets: Target[],
): Site[] | string => {
  const destinations = destinationsOf(path, targets);
  if (typeof destinations === "string") return destinations;
  const sites = sitesOf(path, original);
  if (typeof sites === "string") return sites;
  const version = targets.some((t) => t.id) ? sha256(original) : undefined;
  const ranges = new Map<string, Site>();
  const bindings = new Set<string>();
  for (const target of targets) {
    const { name, suite, id, replacement } = target;
    const problem = (why: string) =>
      "Invalid target " + JSON.stringify([path, suite, name, id]) + ": " + why;
    const operation =
      replacement === null ? "remove" : replacement ? "rename" : "replace";
    const matches = sites.filter((site) => {
      if (
        site.operation !== operation ||
        (site.suite !== undefined && site.suite !== suite) ||
        (site.suitePrefix && !suite?.startsWith(site.suitePrefix)) ||
        (site.name !== undefined && site.name !== name) ||
        (site.prefix && !name.startsWith(site.prefix))
      )
        return false;
      if (id)
        return (
          sha256(JSON.stringify([path, version, site.start, site.end])) === id
        );
      if (target.source) return site.text === target.source;
      return (
        site.name === name &&
        (operation !== "replace" ||
          (site.kind === "call_expression" &&
            /^(?:expect\s*\([\s\S]*\)\s*\.|assert[.(])/.test(site.text)))
      );
    });
    if (matches.length !== 1)
      return problem(
        id
          ? "unknown identifier or case or operation mismatch"
          : "specify one exact original source expression for this case",
      );
    const [site] = matches;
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

export function replaceSites(
  path: string,
  old: string,
  sites: Site[] | undefined,
  values: unknown,
) {
  if (
    !sites?.length ||
    !Array.isArray(values) ||
    values.length !== sites.length
  )
    return;
  const bytes = Buffer.from(old);
  const parts: Buffer[] = [];
  const expected = new Set<string>();
  let cursor = 0;
  let shift = 0;
  for (const [i, { start, end, operation, kind }] of sites.entries()) {
    const value = values[i];
    if (
      typeof value !== "string" ||
      (operation === "remove") !== (value === "")
    )
      return;
    const text = Buffer.from(value);
    parts.push(bytes.subarray(cursor, start), text);
    const at = start + shift;
    if (value) expected.add([at, at + text.length, kind, operation].join(":"));
    shift = at + text.length - end;
    cursor = end;
  }
  const text = Buffer.concat([...parts, bytes.subarray(cursor)]).toString();
  if (
    !expected.size ||
    (sites[0].kind === "expression_statement" && /^\w+$/.test(old))
  )
    return text;
  const updated = sitesOf(path, text);
  if (typeof updated === "string") return;
  for (const { start, end, kind, operation } of updated)
    expected.delete([start, end, kind, operation].join(":"));
  if (!expected.size) return text;
}
