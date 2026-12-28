import { JSON5 } from "bun";
import { spawnSync } from "node:child_process";

import { astGrepCommand } from "../proof.ts";

type Span = { start: number; end: number };
type Node = {
  text: string;
  ruleId: string;
  range: { byteOffset: Span };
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
      "Cannot list assertion imports for " +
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
