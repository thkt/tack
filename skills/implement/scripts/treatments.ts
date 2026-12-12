/// <reference types="node" />
import { objectOf } from "./launch-state.ts";
import { PROOF_KINDS } from "./prompts.ts";
import { introducedMatches, isProofPath, type Judgment, type Match, type Proof, runProof } from "./proof.ts";
import { type Found, isInScope } from "./scope.ts";

export type Treatment = "quoted" | "proven" | "unproven" | "not-shown" | "current-unrunnable" | "base-unrunnable" | "fails-on-both" | "out-of-scope" | "in-scope" | "scope-unrunnable";

export type Basis = Extract<Treatment, "quoted" | "proven" | "in-scope">;

export interface ProofField {
  kind: string;
  path: string;
  content: string;
  rule: string;
}

export interface Finding {
  quote: string;
  proof: ProofField;
  location: string;
  condition: string;
  problem: string;
  action: string;
}

export interface Treated {
  treatment: Treatment;
  quote_valid: boolean;
  current: Judgment | null;
  base: Judgment | null;
  in_scope?: Match[];
  out_of_scope?: Match[];
  scope_reason?: string;
}

export const FINDINGS_UNACCEPTED =
  "`findings` must be an array whose every element is an object with a string `quote`, `location`, `condition`, `problem`, and `action`, and a `proof` object with a string `kind`, `path`, `content`, and `rule`.";

const CITED_EXACTLY = "範囲";
const CITED_PREFIXES = ["完了条件", "不変条件", "状態と遷移"];
const HEADING = /^ {0,3}(#{1,6})\s+(.*)$/;
const FENCE = /^(```|~~~)/;
const ONLY_TABLE_MARKS = /^[|\-:\s]*$/;
const BULLET = /^(?:[-*]|\d+\.) /;

const isCitedHeading = (text: string): boolean => text === CITED_EXACTLY || CITED_PREFIXES.some((prefix) => text.startsWith(prefix));

const isTableLine = (line: string): boolean => line.trim().startsWith("|");

const isTableSeparator = (line: string): boolean => isTableLine(line) && line.includes("-") && ONLY_TABLE_MARKS.test(line);

export const citableLines = (body: string): string[] => {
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
      if (section === null && isCitedHeading(heading[2].trim())) section = level;
      return;
    }
    if (section === null || ONLY_TABLE_MARKS.test(line) || isTableSeparator(lines[index + 1] ?? "")) return;
    cited.push(line);
  });
  return cited;
};

const plainOf = (text: string): string => text.trim().replace(BULLET, "").trim();

export const citedTextOf = (line: string): string => (isTableLine(line) ? line.trim() : plainOf(line));

export const quoteValidIn = (body: string, quote: string): boolean => {
  const plain = plainOf(quote);
  if (plain === "") return false;
  return citableLines(body).some((line) => citedTextOf(line) === (isTableLine(line) ? quote.trim() : plain));
};

const isText = (value: unknown): value is string => typeof value === "string";

const shapedFinding = (value: unknown): Finding | null => {
  const finding = objectOf(value);
  const proof = objectOf(finding?.proof);
  if (finding === null || proof === null) return null;
  const texts = [finding.quote, finding.location, finding.condition, finding.problem, finding.action, proof.kind, proof.path, proof.content, proof.rule];
  return texts.every(isText) ? (finding as unknown as Finding) : null;
};

const proofUnaccepted = ({ kind, path, content, rule }: ProofField): string | null => {
  if (!PROOF_KINDS.includes(kind)) return "`proof.kind` is none of `none`, `test`, and `ast-grep`";
  if (kind === "test") {
    if (path === "" || content === "") return "the `test` proof has an empty `path` or `content`";
    if (rule !== "") return "the `test` proof has a non-empty `rule`";
    if (!isProofPath(path)) {
      return "the `test` proof has a `path` that is not a relative path inside the repository whose file name contains `.test.` or `.spec.`";
    }
    return null;
  }
  if (kind === "ast-grep") {
    if (rule === "") return "the `ast-grep` proof has an empty `rule`";
    return path !== "" || content !== "" ? "the `ast-grep` proof has a non-empty `path` or `content`" : null;
  }
  return path !== "" || content !== "" || rule !== "" ? "the `none` proof has a non-empty `path`, `content`, or `rule`" : null;
};

const QUOTE_UNACCEPTED =
  "`quote` is not empty and is not, apart from surrounding blanks and a leading list marker, one whole line that the rules let you cite; change `quote` to such a line of the Issue, or make it empty";

export const findingsOf = (value: unknown, body: string): Finding[] | { unaccepted: string } => {
  if (!Array.isArray(value)) return { unaccepted: FINDINGS_UNACCEPTED };
  const findings = value.map(shapedFinding);
  if (!findings.every((finding) => finding !== null)) return { unaccepted: FINDINGS_UNACCEPTED };
  const problems = (findings as Finding[]).flatMap((finding, index) => {
    const found = [proofUnaccepted(finding.proof), finding.quote !== "" && !quoteValidIn(body, finding.quote) ? QUOTE_UNACCEPTED : null];
    return found.filter(isText).map((problem) => `finding ${index + 1} of \`findings\`: ${problem}.`);
  });
  return problems.length === 0 ? (findings as Finding[]) : { unaccepted: problems.join(" ") };
};

export const proofOf = ({ kind, path, content, rule }: ProofField): Proof => (kind === "test" ? { kind, path, content } : { kind: "ast-grep", rule });

export const treat = async (
  repo: string, tree: string, base: string, body: string, { quote, proof }: Finding, scope: () => Promise<Found>,
): Promise<Treated> => {
  const quoteValid = quoteValidIn(body, quote);
  const as = (treatment: Treatment, current: Judgment | null = null, atBase: Judgment | null = null): Treated => ({
    treatment,
    quote_valid: quoteValid,
    current,
    base: atBase,
  });
  if (proof.kind === "none") return as(quoteValid ? "quoted" : "unproven");
  const runnable = proofOf(proof);
  const current = await runProof(repo, tree, runnable);
  if (current.verdict === "passes") return as("not-shown", current);
  if (current.verdict === "unrunnable") return as(quoteValid ? "quoted" : "current-unrunnable", current);
  const atBase = await runProof(repo, base, runnable);
  if (quoteValid) return as("quoted", current, atBase);
  if (atBase.verdict === "unrunnable") return as("base-unrunnable", current, atBase);
  if (runnable.kind === "test") return as(atBase.verdict === "passes" ? "proven" : "fails-on-both", current, atBase);
  const matches = current.matches ?? [];
  if (introducedMatches(atBase.matches ?? [], matches).length > 0) return as("proven", current, atBase);
  const found = await scope();
  if ("failed" in found) return { ...as("scope-unrunnable", current, atBase), scope_reason: found.failed };
  const inScope: Match[] = [];
  const outOfScope: Match[] = [];
  for (const match of matches) {
    if (isInScope(found.scope, match)) inScope.push(match);
    else outOfScope.push(match);
  }
  if (inScope.length === 0) return as("out-of-scope", current, atBase);
  return { ...as("in-scope", current, atBase), in_scope: inScope, out_of_scope: outOfScope };
};

export const basisOf = (treatment: Treatment): Basis | null =>
  treatment === "quoted" || treatment === "proven" || treatment === "in-scope" ? treatment : null;
