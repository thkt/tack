/// <reference types="node" />
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson } from "../../../hooks/_lib/gate_record.ts";
import { listOf, nonEmpty, objectOf, oneLine, parseObject, preparedAt, runQuiet, STDERR_LIMIT, stderrOf, writeLaunch } from "./launch-state.ts";
import { type Judgment, type Match, runProof } from "./proof.ts";
import { type Finding, type ProofField, proofOf, type Treated } from "./treatments.ts";

export type FiledState = "pending" | "created" | "existing" | "fixed" | "unrunnable" | "failed";

export interface Filed {
  fingerprint: string;
  state: FiledState;
  url?: string;
  reason?: string;
  at: string;
}

export interface Filing {
  worktree: string;
  pr: string;
  commit: string;
  publicText: (value: string) => string;
}

interface Candidate {
  fingerprint: string;
  finding: Finding;
  treated: Treated;
  latest: boolean;
}

const SIDES = ["self", "independent"] as const;
const FILED_TREATMENTS = ["preexisting", "scope-unrunnable"];
const PROVEN_KINDS = ["ast-grep", "test"];
const ISSUE_BODY_FILE = "issue-body.md";
const TITLE_PREFIX = "[Bug] ";
const TITLE_LIMIT = 120;
const ISSUE_URL = /^https:\/\/\S+\/issues\/[1-9]\d*$/;
const INTERNAL_PATH = "the proof contains an internal path";

export const fingerprintOf = ({ kind, path, content, rule }: ProofField): string =>
  createHash("sha256")
    .update(JSON.stringify(kind === "ast-grep" ? [kind, rule] : [kind, path, content]))
    .digest("hex")
    .slice(0, 40);

const fingerprintLine = (fingerprint: string): string => `tack-proof: ${fingerprint}`;

const isFiled = (finding: Finding, treated: Treated): boolean => {
  if (!PROVEN_KINDS.includes(String(objectOf(finding.proof)?.kind))) return false;
  if (FILED_TREATMENTS.includes(treated.treatment)) return true;
  return treated.treatment === "in-scope" && Array.isArray(treated.out_of_scope) && treated.out_of_scope.length > 0;
};

const candidatesOf = (stored: Record<string, unknown>): Candidate[] => {
  const reviews = listOf(stored, "reviews");
  const found = new Map<string, Candidate>();
  reviews.forEach((entry, round) => {
    const record = objectOf(entry) ?? {};
    for (const side of SIDES) {
      const review = objectOf(record[side]) ?? {};
      const treatments = listOf(review, "treatments");
      listOf(review, "findings").forEach((value, index) => {
        const finding = objectOf(value) as Finding | null;
        const treated = objectOf(treatments[index]) as Treated | null;
        if (finding === null || treated === null || !isFiled(finding, treated)) return;
        const fingerprint = fingerprintOf(finding.proof);
        found.delete(fingerprint);
        found.set(fingerprint, { fingerprint, finding, treated, latest: round === reviews.length - 1 });
      });
    }
  });
  return [...found.values()];
};

const judgmentOf = (root: string, commit: string, { finding, treated, latest }: Candidate): Promise<Judgment> => {
  const recorded = objectOf(treated.current) as Judgment | null;
  if (latest && recorded?.verdict === "fails") return Promise.resolve(recorded);
  return runProof(root, commit, proofOf(finding.proof));
};

type Piece = { kept: boolean; text: string };

const ESCAPABLE = /^[!"$%&'()*+,\-./:;<=>?[\\\]^_`{|}~]$/;
const ESCAPED_BACKTICK = "\\`";

const piecesOf = (text: string): Piece[] => {
  const pieces: Piece[] = [];
  let plain = "";
  const keep = (kept: string) => {
    if (plain !== "") pieces.push({ kept: false, text: plain });
    pieces.push({ kept: true, text: kept });
    plain = "";
  };
  for (let at = 0; at < text.length; ) {
    if (text[at] === "\\" && ESCAPABLE.test(text[at + 1] ?? "")) {
      keep(text.slice(at, at + 2));
      at += 2;
      continue;
    }
    if (text[at] !== "`") {
      plain += text[at];
      at += 1;
      continue;
    }
    const run = (/^`+/.exec(text.slice(at)) as RegExpExecArray)[0];
    const closing = new RegExp(`(?<!\`)${run}(?!\`)`, "g");
    closing.lastIndex = at + run.length;
    const closed = closing.exec(text);
    if (closed === null) {
      plain += ESCAPED_BACKTICK.repeat(run.length);
      at += run.length;
      continue;
    }
    keep(text.slice(at, closed.index + run.length));
    at = closed.index + run.length;
  }
  return plain === "" ? pieces : [...pieces, { kept: false, text: plain }];
};

const quoteReferences = (text: string): string => {
  const pieces = piecesOf(text);
  const quote = pieces.some((piece) => piece.text.includes(ESCAPED_BACKTICK)) ? "``" : "`";
  return pieces
    .map(({ kept, text: piece }) =>
      kept
        ? piece
        : piece.replace(/\\?(@[A-Za-z0-9-]+|#\d+)/g, (found: string, reference: string, at: number) => {
            const before = at > 0 && piece[at - 1] === "`" ? " " : "";
            const after = piece[at + found.length] === "`" ? " " : "";
            return `${before}${quote}${reference}${quote}${after}`;
          }),
    )
    .reduce((joined, piece) => joined + (joined.endsWith("`") && piece.startsWith("`") ? " " : "") + piece, "");
};

const visibleOf =
  (publicText: (value: string) => string) =>
  (value: string): string =>
    quoteReferences(publicText(value));

const fenced = (text: string, info = ""): string => {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${info}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}`;
};

const firstSentenceOf = (text: string): string => {
  const line = text.trim().split(/\r?\n/)[0] ?? "";
  const end = line.search(/[。！？]|[.!?](?=\s|$)/);
  return end === -1 ? line : line.slice(0, end + 1);
};

const titleOf = (condition: string, publicText: (value: string) => string): string => {
  const visible = visibleOf((value) => value);
  const chars = [...publicText(firstSentenceOf(condition))];
  const whole = `${TITLE_PREFIX}${visible(chars.join(""))}`;
  if ([...whole].length <= TITLE_LIMIT) return whole;
  for (let kept = chars.length - 1; kept > 0; kept -= 1) {
    const cut = `${TITLE_PREFIX}${visible(chars.slice(0, kept).join(""))}…`;
    if ([...cut].length <= TITLE_LIMIT) return cut;
  }
  return `${TITLE_PREFIX}…`;
};

const reproductionOf = ({ kind, path, content, rule }: ProofField): string[] =>
  kind === "ast-grep"
    ? [
        "Write the rule below to the file `rule.yml` at the root of the repository.",
        fenced(rule, "yaml"),
        "Run the command below at the root of the repository. It prints the matches.",
        fenced("ast-grep scan --rule rule.yml", "sh"),
      ]
    : [
        "Write the content below to the file at the path that follows it, relative to the root of the repository.",
        fenced(content, "ts"),
        fenced(path),
        "Run the command below at the root of the repository. The test fails.",
        fenced(`bun test ./${path}`, "sh"),
      ];

interface IssueFacts {
  candidate: Candidate;
  matches: Match[];
  pr: string;
  issue: number;
  base: string;
  commit: string;
  visible: (value: string) => string;
}

const issueBodyOf = ({ candidate: { fingerprint, finding, treated }, matches, pr, issue, base, commit, visible }: IssueFacts): string => {
  const line = (label: string, value: string) => `- ${label}: ${visible(oneLine(value))}`;
  const matchLines = matches.map(({ file, line: at, text }) => `- ${visible(`${file}:${at}: ${JSON.stringify(text)}`)}`);
  return `${[
    "## How it was found",
    [
      line("Pull request", pr),
      line("Agreed Issue", `#${issue}`),
      line("Base commit", base),
      line("Published commit", commit),
      line("Treatment", treated.treatment),
    ].join("\n"),
    "## Finding",
    [line("Condition", finding.condition), line("Problem", finding.problem), line("Action", finding.action)].join("\n"),
    ...(finding.proof.kind === "ast-grep" ? ["## Matches", matchLines.join("\n")] : []),
    "## Reproduction",
    ...reproductionOf(finding.proof),
    "## Handling",
    "launch.ts opened this Issue automatically, and it is not an agreed requirement. Before fixing it, decide its scope and completion conditions with /scoping.",
    fingerprintLine(fingerprint),
  ].join("\n\n")}\n`;
};

type Searched = { url: string | null } | { failed: string };

const searchFor = (worktree: string, repository: string, fingerprint: string): Searched => {
  const args = ["api", "search/issues", "--method", "GET", "-f", `q=repo:${repository} is:issue ${fingerprint}`];
  const searched = runQuiet("gh", args, worktree);
  if (searched.status !== 0) return { failed: `gh api search/issues exited ${searched.status ?? searched.signal}: ${stderrOf(searched)}` };
  const items = parseObject(searched.stdout)?.items;
  if (!Array.isArray(items)) {
    return { failed: `gh api search/issues printed no items: ${oneLine(searched.stdout).slice(0, STDERR_LIMIT)}` };
  }
  const same = items
    .map(objectOf)
    .find((item) => typeof item?.body === "string" && item.body.split(/\r?\n/).includes(fingerprintLine(fingerprint)));
  if (same === undefined) return { url: null };
  return { url: nonEmpty(same?.html_url) ? same.html_url : "unknown" };
};

const createdUrlOf = (stdout: string): string | null => {
  const last = stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "").at(-1) ?? "";
  return ISSUE_URL.test(last) ? last : null;
};

const filedOf = (value: unknown): Filed | null => {
  const entry = objectOf(value);
  return entry !== null && typeof entry.fingerprint === "string" && typeof entry.state === "string" ? (entry as unknown as Filed) : null;
};

const saveFiled = (launchPath: string, entry: Filed): Filed => {
  const stored = objectOf(readJson(launchPath)) ?? {};
  const kept = listOf(stored, "filed").filter((value) => filedOf(value)?.fingerprint !== entry.fingerprint);
  writeLaunch(launchPath, { ...stored, filed: [...kept, entry] });
  return entry;
};

export const fileDefects = async ({ worktree, pr, commit, publicText }: Filing): Promise<Filed[]> => {
  const prepared = preparedAt(worktree);
  if (prepared === null) return [];
  const { gate, launchPath, stored, launch } = prepared;
  const previous = new Map(
    listOf(stored, "filed")
      .map(filedOf)
      .filter((entry): entry is Filed => entry !== null)
      .map((entry) => [entry.fingerprint, entry]),
  );
  const visible = visibleOf(publicText);
  const results: Filed[] = [];
  for (const candidate of candidatesOf(stored)) {
    const { fingerprint, finding } = candidate;
    const record = (state: FiledState, detail: { url: string } | { reason: string }): Filed =>
      saveFiled(launchPath, { fingerprint, state, ...detail, at: new Date().toISOString() });
    const before = previous.get(fingerprint);
    if (before?.state === "created" || before?.state === "existing") {
      results.push(before);
      continue;
    }
    if (before?.state === "pending") {
      const found = searchFor(worktree, launch.repository, fingerprint);
      if ("failed" in found) results.push(record("pending", { reason: found.failed }));
      else results.push(found.url === null ? before : record("existing", { url: found.url }));
      continue;
    }
    const judgment = await judgmentOf(gate.root, commit, candidate);
    if (judgment.verdict === "passes") {
      results.push(record("fixed", { reason: `The proof passes at the published commit ${commit}.` }));
      continue;
    }
    if (judgment.verdict === "unrunnable") {
      results.push(record("unrunnable", { reason: `${judgment.reason}: ${oneLine(judgment.output).slice(0, STDERR_LIMIT)}` }));
      continue;
    }
    const { rule, content } = finding.proof;
    if (publicText(rule) !== rule || publicText(content) !== content) {
      results.push(record("failed", { reason: INTERNAL_PATH }));
      continue;
    }
    const found = searchFor(worktree, launch.repository, fingerprint);
    if ("failed" in found) {
      results.push(record("failed", { reason: found.failed }));
      continue;
    }
    if (found.url !== null) {
      results.push(record("existing", { url: found.url }));
      continue;
    }
    const bodyFile = join(gate.dir, ISSUE_BODY_FILE);
    const facts = { candidate, matches: judgment.matches ?? [], pr, issue: launch.issue, base: launch.base, commit, visible };
    writeFileSync(bodyFile, issueBodyOf(facts), "utf8");
    record("pending", { reason: "gh issue create was called and has not returned an Issue URL." });
    const args = ["issue", "create", "--repo", launch.repository, "--title", titleOf(finding.condition, publicText), "--body-file", bodyFile];
    const created = runQuiet("gh", args, worktree);
    if (created.status !== 0) {
      results.push(record("failed", { reason: `gh issue create exited ${created.status ?? created.signal}: ${stderrOf(created)}` }));
      continue;
    }
    const url = createdUrlOf(created.stdout);
    results.push(
      url === null
        ? record("pending", { reason: `gh issue create printed no Issue URL: ${oneLine(created.stdout).slice(0, STDERR_LIMIT)}` })
        : record("created", { url }),
    );
  }
  return results;
};
