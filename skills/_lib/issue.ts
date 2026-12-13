import { outputOf, parseObject, runQuiet } from "./repository.ts";

const TYPE_BY_PREFIX: Record<string, string> = { bug: "fix", feature: "feat", docs: "docs", chore: "chore" };

export const issuePrefixes = Object.keys(TYPE_BY_PREFIX).map((key) => `[${key[0].toUpperCase()}${key.slice(1)}]`);

export function issueDraftOf(title: string, body: unknown): { type: string } | { reason: string; detail: string } {
  const prefix = (/^\[(\w+)\]/.exec(title)?.[1] ?? "").toLowerCase();
  if (!Object.hasOwn(TYPE_BY_PREFIX, prefix)) {
    return { reason: "issue-untyped", detail: `Start the Issue title with one of ${issuePrefixes.join(", ")}.` };
  }
  if (typeof body !== "string") return { reason: "issue-unreadable", detail: "Missing Issue body." };
  if (!body.trim()) return { reason: "issue-empty", detail: "The Issue body is empty." };
  return { type: TYPE_BY_PREFIX[prefix] };
}

const CITED_EXACTLY = "範囲";
const CITED_PREFIXES = ["完了条件", "不変条件", "状態と遷移"];
export const optionalIssueHeadings = CITED_PREFIXES.slice(1);
const HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
const FENCE = /^(```|~~~)/;
const ONLY_TABLE_MARKS = /^[|\-:\s]*$/;
const BULLET = /^(?:[-*]|\d+\.) /;

const citedHeading = (text: string) => text === CITED_EXACTLY ? text : CITED_PREFIXES.find((prefix) => text.startsWith(prefix));

const isTableLine = (line: string): boolean => line.trim().startsWith("|");

const isTableSeparator = (line: string): boolean => isTableLine(line) && line.includes("-") && ONLY_TABLE_MARKS.test(line);

export const requirementsOf = (body: string) => {
  const missing = new Set([CITED_EXACTLY, CITED_PREFIXES[0]]);
  let required = "";
  const lines = body.split(/\r?\n/);
  const cited: string[] = [];
  let fence: string | null = null;
  let section: number | null = null;
  lines.forEach((line, index) => {
    if (FENCE.test(line.trimStart())) {
      const mark = line.trimStart()[0];
      if (fence === null) fence = mark;
      else if (fence === mark) fence = null;
      return;
    }
    const heading = fence === null ? HEADING.exec(line) : null;
    if (heading !== null) {
      const level = heading[1].length;
      if (section !== null && level <= section) section = null;
      const name = citedHeading(heading[2].trim());
      if (section === null && name) {
        section = level;
        required = level === 2 ? name : "";
      }
      return;
    }
    if (section === null || ONLY_TABLE_MARKS.test(line) || isTableSeparator(lines[index + 1] ?? "")) return;
    if (citedTextOf(line)) missing.delete(required);
    cited.push(line);
  });
  return { citable_lines: cited, missing_sections: [...missing] };
};

export const citableLines = (body: string): string[] => requirementsOf(body).citable_lines;

const plainOf = (text: string): string => text.trim().replace(BULLET, "").trim();

export const citedTextOf = (line: string): string => (isTableLine(line) ? line.trim() : plainOf(line));

export const quoteValidIn = (body: string, quote: string): boolean => {
  const plain = plainOf(quote);
  if (plain === "") return false;
  return citableLines(body).some((line) => citedTextOf(line) === (isTableLine(line) ? quote.trim() : plain));
};

export type ViewedIssue = Record<string, unknown> & { title: string; state: string };

export const viewIssue = (issue: number | string, repository: string, fields: string, cwd: string): ViewedIssue | string => {
  const viewed = runQuiet("gh", ["issue", "view", String(issue), "--repo", repository, "--json", fields], cwd);
  const found = viewed.status === 0 ? parseObject(viewed.stdout) : null;
  if (!found || typeof found.title !== "string" || typeof found.state !== "string") {
    return `gh could not read Issue #${issue} of ${repository}: ${outputOf(viewed)}`;
  }
  return found as ViewedIssue;
};

export const openDraftOf = (issue: number | string, found: ViewedIssue) =>
  found.state === "OPEN" ? issueDraftOf(found.title, found.body) : { reason: "issue-not-open", detail: `Issue #${issue} is ${found.state}, not OPEN.` };
