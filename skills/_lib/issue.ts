import { hash } from "node:crypto";
import { objectOf, outputOf, parseObject, runQuiet } from "./repository.ts";

const TYPE_BY_PREFIX: Record<string, string> = {
  bug: "fix",
  feature: "feat",
  docs: "docs",
  chore: "chore",
};

const issuePrefixes = Object.keys(TYPE_BY_PREFIX).map(
  (key) => `[${key[0].toUpperCase()}${key.slice(1)}]`,
);

function issueType(title: string) {
  const prefix = (/^\[(\w+)\]/.exec(title)?.[1] ?? "").toLowerCase();
  return Object.hasOwn(TYPE_BY_PREFIX, prefix) ? TYPE_BY_PREFIX[prefix] : null;
}

export const addsMissingPrefix = (prior: string, title: string) =>
  !issueType(prior) && title.replace(/^\[\w+\]\s+/, "") === prior;

export function issueDraftOf(
  title: string,
  body: unknown,
): { type: string } | { reason: string; detail: string } {
  const type = issueType(title);
  if (!type) {
    return {
      reason: "issue-untyped",
      detail: `Start the Issue title with one of ${issuePrefixes.join(", ")}.`,
    };
  }
  if (typeof body !== "string")
    return { reason: "issue-unreadable", detail: "Missing Issue body." };
  if (!body.trim())
    return { reason: "issue-empty", detail: "The Issue body is empty." };
  return { type };
}

const CITED_EXACTLY = "範囲";
const CITED_PREFIXES = ["完了条件", "不変条件", "状態と遷移"];
const REQUIRED = [CITED_EXACTLY, CITED_PREFIXES[0]];

export const issueFormat = [
  "Title prefixes: " + issuePrefixes.join(", "),
  "--draft accepts incomplete plans. For implementation use an OPEN Issue with a typed title and both sections.",
  ...REQUIRED.map((name) => "## " + name),
  "Under ## 検証 use separate bullets - ローカル検査必須 or - 撮影必須 only when required.",
  "Optional sections: " +
    CITED_PREFIXES.slice(1)
      .map((name) => "## " + name)
      .join(", "),
].join("\n");

const HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
const closingFenceOf = (line: string) => {
  const fence = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
  if (!fence) return null;
  return new RegExp("^ {0,3}" + fence[0] + "{" + fence.length + ",}[ \\t]*$");
};

export function checkedDraft(title: string, body: string) {
  const draft = issueDraftOf(title, body);
  if ("reason" in draft) throw new Error(draft.detail);
  const lines = body.trim().split(/\r\n?|\n/);
  const close = closingFenceOf(lines[0]);
  if (
    close &&
    lines.findIndex((line, i) => i > 0 && close.test(line)) === lines.length - 1
  )
    throw new Error("Remove the outer fence from the Issue body.");
  return draft;
}

const ONLY_TABLE_MARKS = /^[|\-:\s]*$/;
const BULLET = /^(?:[-*]|\d+\.) /;

const citedHeading = (text: string) =>
  text === CITED_EXACTLY
    ? text
    : CITED_PREFIXES.find((prefix) => text.startsWith(prefix));

const isTableLine = (line: string): boolean => line.trim().startsWith("|");

const isTableSeparator = (line: string): boolean =>
  isTableLine(line) && line.includes("-") && ONLY_TABLE_MARKS.test(line);

export const requirementsOf = (body: string) => {
  const missing = new Set(REQUIRED);
  const checks: { check_required?: true; capture_required?: true } = {};
  let verification = false;
  let comment = false;
  let required = "";
  const lines = body.split(/\r\n?|\n/);
  const cited: string[] = [];
  let fence: RegExp | null = null;
  let section: number | null = null;
  lines.forEach((line, index) => {
    if (!fence && (comment || line.includes("<!--"))) {
      const hidden = comment || line.trimStart().startsWith("<!--");
      const text = comment ? line : line.replace(/(`+)[^`]*?\1/g, "");
      for (const token of text.matchAll(/<!--|-->/g))
        comment = token[0] === "<!--";
      if (hidden) return;
    }
    if (fence === null) {
      fence = closingFenceOf(line);
      if (fence) return;
    } else if (fence.test(line)) {
      fence = null;
      return;
    }
    const heading = fence === null ? HEADING.exec(line) : null;
    if (heading !== null) {
      const level = heading[1].length;
      if (section !== null && level <= section) section = null;
      verification = level === 2 && heading[2].trim() === "検証";
      const name = citedHeading(heading[2].trim());
      if (section === null && name) {
        section = level;
        required = level === 2 ? name : "";
      }
      return;
    }
    if (verification && !fence) {
      const label = /^ {0,3}[-*+]\s+(.+)$/.exec(line.trimEnd())?.[1];
      if (label === "ローカル検査必須") checks.check_required = true;
      if (label === "撮影必須") checks.capture_required = true;
    }
    if (
      section === null ||
      ONLY_TABLE_MARKS.test(line) ||
      isTableSeparator(lines[index + 1] ?? "")
    )
      return;
    if (citedTextOf(line)) missing.delete(required);
    cited.push(line);
  });
  return { ...checks, citable_lines: cited, missing_sections: [...missing] };
};

const plainOf = (text: string): string =>
  text.trim().replace(BULLET, "").trim();

export const citedTextOf = (line: string): string =>
  isTableLine(line) ? line.trim() : plainOf(line);

export const quoteValidIn = (body: string, quote: string): boolean => {
  const plain = plainOf(quote);
  if (plain === "") return false;
  return requirementsOf(body).citable_lines.some(
    (line) => citedTextOf(line) === (isTableLine(line) ? quote.trim() : plain),
  );
};

export interface ViewedIssue extends Record<string, unknown> {
  title: string;
  state: string;
}

const issueFields = {
  implementation: "number,title,body,state,url",
  start: "number,title,body,state,url,comments",
};

export const viewIssue = (
  issue: number,
  repository: string,
  cwd: string,
  purpose: keyof typeof issueFields = "implementation",
): ViewedIssue | string => {
  const viewed = runQuiet(
    "gh",
    [
      "issue",
      "view",
      String(issue),
      "--repo",
      repository,
      "--json",
      issueFields[purpose],
    ],
    cwd,
  );
  const found = viewed.status === 0 ? parseObject(viewed.stdout) : null;
  if (
    !found ||
    typeof found.title !== "string" ||
    typeof found.state !== "string"
  ) {
    return `gh could not read Issue #${issue} of ${repository}: ${outputOf(viewed)}`;
  }
  const expected = `https://github.com/${repository}/issues/${issue}`;
  if (
    typeof found.url !== "string" ||
    found.url.toLowerCase() !== expected.toLowerCase() ||
    found.number !== issue
  ) {
    return `Cannot verify the requested Issue ${expected}.`;
  }
  return found as ViewedIssue;
};

export const openDraftOf = (issue: number | string, found: ViewedIssue) =>
  found.state === "OPEN"
    ? issueDraftOf(found.title, found.body)
    : {
        reason: "issue-not-open",
        detail: `Issue #${issue} is ${found.state}, not OPEN.`,
      };

export const investigationMarker = (title: string, body: string) =>
  `<!-- tack:investigation ${hash("sha256", JSON.stringify([title, body]))} -->`;

export const investigationsOf = (
  title: string,
  body: string,
  comments: unknown[],
) => {
  const marker = investigationMarker(title, body);
  return comments.flatMap((comment) => {
    const text = objectOf(comment)?.body;
    if (typeof text !== "string") throw new Error("Unreadable Issue comment.");
    const [first, ...lines] = text.split(/\r?\n/);
    const detail = lines.join("\n").trim();
    return first === marker && detail ? [detail] : [];
  });
};
