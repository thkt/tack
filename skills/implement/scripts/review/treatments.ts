import { objectOf } from "../../../_lib/repository.ts";
import { PROOF_KINDS, quoteOf } from "../prompts.ts";
import {
  introducedMatches,
  isProofPath,
  type Judgment,
  type Match,
  type Proof,
  type ReviewProof,
} from "../proof.ts";
import { type Found, splitByScope } from "./scope.ts";

type Treatment =
  | "quoted"
  | "proven"
  | "unproven"
  | "not-shown"
  | "current-unrunnable"
  | "base-unrunnable"
  | "fails-on-both"
  | "out-of-scope"
  | "in-scope"
  | "scope-unrunnable";

type Basis = Extract<Treatment, "quoted" | "proven" | "in-scope">;

export interface ProofField {
  kind: string;
  path: string;
  content: string;
  rule: string;
}

export interface Finding {
  evidence?: {
    occurrence: string;
    expected: string;
    observed: string;
    impact: string;
  };
  quote: string;
  proof: ProofField;
  locations: string[];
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

const FINDINGS_UNACCEPTED =
  "`findings` must be an array whose every element is an object with an integer `quote_id`, a string array `locations`, string fields `condition`, `problem`, and `action`, and a `proof` object with a string `kind`, `path`, `content`, and `rule`.";

const isText = (value: unknown): value is string => typeof value === "string";

const shapedFinding = (value: unknown, lines: Record<number, string>) => {
  const raw = objectOf(value);
  if (!raw) return null;
  const { quote_id, ...finding } = raw;
  const quote = quoteOf(lines, quote_id);
  const proof = objectOf(finding.proof);
  if (proof === null) return null;
  if (finding.evidence !== undefined) {
    const evidence = objectOf(finding.evidence);
    if (
      !evidence ||
      ![
        evidence.occurrence,
        evidence.expected,
        evidence.observed,
        evidence.impact,
      ].every(isText)
    )
      return null;
  }
  if (!Array.isArray(finding.locations) || !finding.locations.every(isText))
    return null;
  const texts = [
    finding.condition,
    finding.problem,
    finding.action,
    proof.kind,
    proof.path,
    proof.content,
    proof.rule,
  ];
  return texts.every(isText)
    ? ({ ...finding, quote } as unknown as Finding)
    : null;
};

export const proofUnaccepted = ({
  kind,
  path,
  content,
  rule,
}: ProofField): string | null => {
  if (!PROOF_KINDS.includes(kind))
    return "`proof.kind` is none of `none`, `test`, and `ast-grep`";
  if (kind === "test") {
    if (path === "" || content === "")
      return "the `test` proof has an empty `path` or `content`";
    if (rule !== "") return "the `test` proof has a non-empty `rule`";
    if (!isProofPath(path)) {
      return "the `test` proof has a `path` that is not a relative path inside the repository whose file name contains `.test.` or `.spec.`";
    }
    return null;
  }
  if (kind === "ast-grep") {
    if (rule === "") return "the `ast-grep` proof has an empty `rule`";
    return path !== "" || content !== ""
      ? "the `ast-grep` proof has a non-empty `path` or `content`"
      : null;
  }
  return path !== "" || content !== "" || rule !== ""
    ? "the `none` proof has a non-empty `path`, `content`, or `rule`"
    : null;
};

export const findingsOf = (
  value: unknown,
  lines: Record<number, string>,
): Finding[] | { unaccepted: string } => {
  if (!Array.isArray(value)) return { unaccepted: FINDINGS_UNACCEPTED };
  const findings = value.map((item) => shapedFinding(item, lines));
  if (!findings.every((finding) => finding !== null))
    return { unaccepted: FINDINGS_UNACCEPTED };
  const problems = findings.flatMap((finding, index) => {
    const found = [
      proofUnaccepted(finding.proof),
      finding.quote === undefined ? "choose a listed `quote_id` or 0" : null,
    ];
    return found
      .filter(isText)
      .map((problem) => `finding ${index + 1} of \`findings\`: ${problem}.`);
  });
  return problems.length === 0 ? findings : { unaccepted: problems.join(" ") };
};

export const proofOf = ({ kind, path, content, rule }: ProofField): Proof =>
  kind === "test" ? { kind, path, content } : { kind: "ast-grep", rule };

export const treat = async (
  measure: ReviewProof,
  tree: string,
  base: string,
  lines: string[],
  { quote, proof }: Finding,
  scope: () => Promise<Found>,
): Promise<Treated> => {
  const quoteValid = lines.includes(quote);
  const as = (
    treatment: Treatment,
    current: Judgment | null = null,
    atBase: Judgment | null = null,
  ): Treated => ({
    treatment,
    quote_valid: quoteValid,
    current,
    base: atBase,
  });
  if (proof.kind === "none") return as(quoteValid ? "quoted" : "unproven");
  const runnable = proofOf(proof);
  const [current, atBase] = await Promise.all([
    measure(tree, runnable),
    measure(base, runnable),
  ]);
  if (current.verdict === "passes") return as("not-shown", current, atBase);
  if (current.verdict === "unrunnable")
    return as(quoteValid ? "quoted" : "current-unrunnable", current, atBase);
  if (quoteValid) return as("quoted", current, atBase);
  if (atBase.verdict === "unrunnable")
    return as("base-unrunnable", current, atBase);
  if (runnable.kind === "test")
    return as(
      atBase.verdict === "passes" ? "proven" : "fails-on-both",
      current,
      atBase,
    );
  const matches = current.matches ?? [];
  if (introducedMatches(atBase.matches ?? [], matches).length > 0)
    return as("proven", current, atBase);
  const found = await scope();
  if ("failed" in found)
    return {
      ...as("scope-unrunnable", current, atBase),
      scope_reason: found.failed,
    };
  const split = splitByScope(found.scope, matches);
  if (split.in_scope.length === 0) return as("out-of-scope", current, atBase);
  return { ...as("in-scope", current, atBase), ...split };
};

export const basisOf = (treatment: Treatment): Basis | null =>
  treatment === "quoted" || treatment === "proven" || treatment === "in-scope"
    ? treatment
    : null;
