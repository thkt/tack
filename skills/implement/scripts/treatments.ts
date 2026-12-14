/// <reference types="node" />
import { citedTextOf, quoteValidIn } from "../../_lib/issue.ts";
import { git } from "../../_lib/gate_record.ts";
import { nonEmpty, objectOf } from "./launch-state.ts";
import { PROOF_KINDS } from "./prompts.ts";
import { introducedMatches, isProofPath, type Judgment, type Match, type Proof, runProof } from "./proof.ts";
import { type Found, splitByScope } from "./scope.ts";

type Treatment = "unsupported" | "deferred" | "quoted" | "proven" | "unproven" | "not-shown" | "current-unrunnable" | "base-unrunnable" | "fails-on-both" | "out-of-scope" | "in-scope" | "scope-unrunnable";

type Basis = Extract<Treatment, "quoted" | "proven" | "in-scope">;

export interface ProofField {
  kind: string;
  path: string;
  content: string;
  rule: string;
}

interface Evidence {
  role: string;
  source: string;
  excerpt: string;
  fact: string;
}

export interface Finding {
  evidence?: Evidence[];
  impact?: string;
  applies?: string;
  quote: string;
  proof: ProofField;
  location: string;
  condition: string;
  problem: string;
  action: string;
}

export interface Treated {
  treatment: Treatment;
  reason?: string;
  deferred_by?: string;
  comparison?: string[];
  unverified?: number[];
  quote_valid: boolean;
  current: Judgment | null;
  base: Judgment | null;
  in_scope?: Match[];
  out_of_scope?: Match[];
  scope_reason?: string;
}

const FINDINGS_UNACCEPTED =
  "`findings` must contain objects with string quote, location, condition, impact, applies, problem and action, a proof with string kind, path, content and rule, and evidence entries with role trigger, impact or support and nonblank source, excerpt and fact.";

const isText = (value: unknown): value is string => typeof value === "string";

const isEvidence = (value: unknown): value is Evidence => {
  const item = objectOf(value);
  return item !== null && [item.source, item.excerpt, item.fact, item.role].every(nonEmpty) &&
    ["trigger", "impact", "support"].includes(String(item.role));
};

export const shapedFinding = (value: unknown): Finding | null => {
  const finding = objectOf(value);
  const proof = objectOf(finding?.proof);
  if (finding === null || proof === null) return null;
  const texts = [finding.quote, finding.location, finding.condition, finding.problem, finding.action, proof.kind, proof.path, proof.content, proof.rule];
  if (finding.evidence !== undefined && (!Array.isArray(finding.evidence) || !finding.evidence.every(isEvidence))) return null;
  if (![finding.impact, finding.applies].every(field => field === undefined || isText(field))) return null;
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

const proofTreatment = async (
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
  const split = splitByScope(found.scope, matches);
  if (split.in_scope.length === 0) return as("out-of-scope", current, atBase);
  return { ...as("in-scope", current, atBase), ...split };
};

export const basisOf = (treatment: Treatment): Basis | null =>
  treatment === "quoted" || treatment === "proven" || treatment === "in-scope" ? treatment : null;

const confirmed = (repo: string, tree: string, base: string, body: string, { source, excerpt, fact }: Evidence): boolean => {
  if (!excerpt.includes(fact)) return false;
  if (source === "issue") return quoteValidIn(body, excerpt);
  const path = source.replace(/^base:/, "");
  if (path.includes(":") || path.includes("\0") || isProofPath(path)) return false;
  const contents = git(["cat-file", "blob", (path === source ? tree : base) + ":" + path], repo);
  return contents !== null && ("\n" + contents + "\n").includes("\n" + excerpt + "\n");
};

export const treat = async (
  repo: string, tree: string, base: string, body: string, finding: Finding, scope: () => Promise<Found>,
): Promise<Treated> => {
  const result = await proofTreatment(repo, tree, base, body, finding, scope);
  const evidence = finding.evidence ?? [];
  const verified = evidence.filter(item => confirmed(repo, tree, base, body, item));
  const unverified = evidence.flatMap((item, index) => verified.includes(item) ? [] : [index]);
  if (unverified.length) result.unverified = unverified;
  const supports = (role: string, statement: string | undefined) => {
    const items = evidence.filter(item => item.role === role);
    return nonEmpty(statement) && items.length > 0 && items.every(item => verified.includes(item) && statement.includes(item.fact));
  };
  const missing = [];
  if (!supports("trigger", finding.condition)) missing.push("trigger");
  if (!supports("impact", finding.impact) || !nonEmpty(finding.problem)) missing.push("impact");
  if (!missing.length) {
    const decision = basisOf(result.treatment) ? "Required by " : "Optional due to ";
    return { ...result, reason: "Verified trigger and impact. " + decision + result.treatment + "." };
  }
  const reason = "Missing verified " + missing.join(" and ") + " evidence (" + result.treatment + ").";
  return { ...result, treatment: basisOf(result.treatment) ? "unsupported" : result.treatment, reason };
};

export interface Deferral {
  key: string;
  digest: string;
  reason: string;
  finding: Finding;
}

const factsOf = (finding: Finding, ignored: number[] = []) => JSON.stringify([...new Set(finding.evidence?.filter((_, index) => !ignored.includes(index)).map(
  ({ role, source, excerpt, fact }) => JSON.stringify([role, source, source === "issue" ? citedTextOf(excerpt) : excerpt, fact]),
))].sort());

export const reconsider = (result: Treated, finding: Finding, decisions: Deferral[], digest: string): Treated => {
  if (!decisions.length) return result;
  const comparison = [];
  for (const decision of decisions) {
    const earlier = decision.finding;
    const changed = [];
    if (decision.digest !== digest) changed.push("agreement");
    if (citedTextOf(earlier.quote) !== citedTextOf(finding.quote)) changed.push("requirement");
    if (earlier.condition !== finding.condition) changed.push("condition");
    if (!earlier.impact || earlier.impact !== finding.impact) changed.push("impact");
    if (!earlier.evidence?.length || factsOf(earlier) !== factsOf(finding, result.unverified)) changed.push("evidence");
    if (finding.applies !== decision.reason) changed.push("reason not confirmed");
    if (!changed.length && basisOf(result.treatment)) {
      return { ...result, treatment: "deferred", deferred_by: decision.key, reason: decision.reason };
    }
    comparison.push(decision.key + ": " + (changed.join(", ") || result.treatment));
  }
  return { ...result, comparison };
};
