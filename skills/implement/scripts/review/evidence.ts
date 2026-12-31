import { judgments } from "../prompts.ts";
import { isDeepStrictEqual } from "node:util";
import { nonEmpty, objectOf } from "../../../_lib/repository.ts";
import { sha256, type Side } from "../launch/state.ts";
import type { Fault, Judgment } from "../proof.ts";
import {
  proofUnaccepted,
  type Finding,
  type ProofField,
  type Treated,
} from "./treatments.ts";
import type { Recheck } from "./rechecks.ts";

export interface Report {
  key: string;
  side: Side;
  finding: Finding;
  check: Treated;
  origin: "new" | "required" | "pending" | "watch";
  recheck?: Recheck;
  needs_correction?: boolean;
  pending_faults?: Fault[];
  pending_corrections?: ProofField[];
  prior_duplicate?: {
    key: string;
  };
  prior_candidates?: string[];
  prior_dependencies?: string[];
  fault?: { change: Fault; result: Judgment };
}

export interface Reference {
  key: string;
  round: number;
}

type Priority = "required" | "pending" | "optional";

interface Waiver extends Reference {
  reason: string;
}

export interface Evaluation {
  key: string;
  token: string;
  quote: string;
  judgment: (typeof judgments)[number];
  comparison?: {
    method: "none" | "measurement" | "execution-path";
    base: string;
    current: string;
  };

  verification: string;
  occurrence: string;
  expected: string;
  observed: string;
  impact: string;
  missing: string[];
  question: string;
  question_answered?: boolean;
  duplicate: string;
  separation?: string;
  depends_on: string[];
  waivers: Waiver[];
  correction: ProofField;
  fault: Fault;
}

export interface Stage {
  phase: "initial" | "verification";
  cases: Report[];
  evaluations: Evaluation[];
}

function sealedMeasurementNotes({ finding, check }: Report) {
  if (finding.proof.kind === "none")
    return "No executable proof supplied for either version";
  if (finding.proof.kind === "ast-grep")
    return "Static scan. Match ranges are recorded instead of executable coverage";
  return [check.current, check.base].map((outcome) => {
    if (outcome?.verdict === "unrunnable") return outcome.reason;
    return "line coverage unavailable";
  });
}

export const tokenFor = (context: string, phase: string, report: Report) =>
  sha256(JSON.stringify([context, phase, report]));

type WaiverSource = Reference & { target?: Record<string, unknown> };

export function verdictChange(target: WaiverSource["target"], check: Treated) {
  for (const version of ["current", "base"] as const) {
    const prior = target?.[version];
    if (prior === undefined) continue;
    const before = objectOf(prior)?.verdict ?? "none";
    const result = check[version];
    const after = result?.verdict ?? "none";
    if (before === after) continue;
    if (typeof before !== "string") return `invalid prior ${version} verdict`;
    const reason =
      result?.verdict === "unrunnable" ? ` (${result.reason})` : "";
    return `${version} verdict changed: ${before} -> ${after}${reason}`;
  }
}

function waiverProblem(
  selected: Waiver[],
  sources: WaiverSource[],
  check: Treated,
) {
  const invalid = "missing or invalid waiver reference";
  if (!Array.isArray(selected)) return invalid;
  if (!selected.length) return;
  const [choice] = selected;
  if (selected.length !== 1 || !nonEmpty(choice?.reason) || "applies" in choice)
    return invalid;
  const source = sources.find(
    ({ key, round }) => key === choice.key && round === choice.round,
  );
  if (!source) return invalid;
  const change = verdictChange(source.target, check);
  if (change) return `waiver ${source.key} ${change}`;
}

export const requestsVerification = ({ correction, fault }: Evaluation) =>
  correction.kind !== "none" || !!fault.path;

export function verificationKeys({ cases, evaluations }: Stage) {
  const keys = new Set<string>();
  const links = new Map<string, Set<string>>();
  for (const [i, item] of cases.entries()) {
    const { key } = item;
    const v = evaluations[i];
    if (requestsVerification(v)) keys.add(key);
    const related = [
      item.prior_duplicate?.key,
      ...(item.prior_candidates ?? []),
      ...(item.prior_dependencies ?? []),
      v.duplicate,
      ...v.depends_on,
    ];
    for (const other of related.filter(nonEmpty)) {
      links.getOrInsertComputed(key, () => new Set()).add(other);
      links.getOrInsertComputed(other, () => new Set()).add(key);
    }
  }
  for (const key of keys)
    for (const other of links.get(key) ?? []) keys.add(other);
  return keys;
}

export function checkStage(
  stage: Stage,
  context: string,
  lines: string[],
  waivers: WaiverSource[],
  confirmations: Reference[] = [],
  initial?: Stage,
) {
  const prior = initial && { initial, selected: verificationKeys(initial) };
  return checkAssessment(
    stage.evaluations,
    stage,
    context,
    lines,
    waivers,
    confirmations,
    prior,
  );
}

export function checkAssessment(
  answers: Evaluation[],
  { cases, phase }: Pick<Stage, "cases" | "phase">,
  context: string,
  lines: string[],
  waivers: WaiverSource[],
  confirmations: Reference[],
  prior?: { initial: Stage; selected: Set<string> },
): [number, Evaluation][] {
  const unexecuted: [number, Evaluation][] = [];
  const keys = new Set(cases.map((item) => item.key));
  const seen = new Set<string>();
  if (keys.size !== cases.length) throw Error("Duplicate case");
  if (!Array.isArray(answers) || answers.length !== cases.length)
    throw Error("Incomplete assessment");
  for (const [i, report] of cases.entries()) {
    const evaluation = answers[i];
    const { key, check, finding } = report;
    const reject = (reason: string): never => {
      throw Error(key + ": " + reason);
    };
    const reused =
      prior &&
      !prior.selected.has(key) &&
      isDeepStrictEqual(evaluation, prior.initial.evaluations[i]) &&
      isDeepStrictEqual(report, prior.initial.cases[i]);
    if (
      evaluation?.key !== key ||
      (!reused && evaluation.token !== tokenFor(context, phase, report))
    )
      reject("stale evidence: key or token mismatch");
    if (!judgments.includes(evaluation.judgment)) reject("invalid judgment");
    const missing = (
      ["occurrence", "expected", "observed", "impact", "verification"] as const
    ).find((field) => !nonEmpty(evaluation[field]));
    if (missing) reject(`${missing} requires nonempty evidence`);

    if (
      !Array.isArray(evaluation.missing) ||
      !evaluation.missing.every(nonEmpty)
    )
      reject("missing must list nonempty evidence gaps or be []");
    if (
      typeof evaluation.question !== "string" ||
      (evaluation.judgment === "human-decision") !==
        nonEmpty(evaluation.question)
    )
      reject(
        "question must be specific for human-decision evaluations and empty otherwise",
      );
    if (
      typeof evaluation.quote !== "string" ||
      (evaluation.quote && !lines.includes(evaluation.quote))
    )
      reject("quote must match a full citable line or be empty");
    if (
      evaluation.question_answered !== undefined &&
      typeof evaluation.question_answered !== "boolean"
    )
      reject("question_answered must be a boolean");
    if (
      evaluation.question_answered &&
      (evaluation.judgment !== "human-decision" ||
        !confirmations.some((ref) => ref.key === key))
    )
      reject(
        "Set question_answered to false unless a human answer resolves this key's human decision.",
      );
    const comparison = evaluation.comparison;
    const observed = comparison && comparison.method !== "none";
    if (observed && !nonEmpty(comparison.base))
      reject("invalid version comparison: missing base result");
    if (observed && !nonEmpty(comparison.current))
      reject("invalid version comparison: missing current result");
    if (
      observed &&
      (evaluation.judgment !== "regression" ||
        finding.proof.kind !== "none" ||
        !["measurement", "execution-path"].includes(comparison.method) ||
        comparison.base.trim() === comparison.current.trim() ||
        check.current !== null ||
        check.base !== null)
    )
      reject(
        "invalid version comparison: regression without proof needs distinct base and current results, otherwise use method none",
      );
    if (requiredJudgment(evaluation.judgment) && evaluation.missing.length)
      reject("unsupported obligation: missing evidence remains");
    if (
      evaluation.judgment === "agreement" &&
      !evaluation.quote &&
      (report.origin === "new" || !confirmations.some((ref) => ref.key === key))
    )
      reject("unsupported obligation: missing agreement quote");
    if (
      evaluation.judgment === "regression" &&
      !observed &&
      (finding.proof.kind !== "test" ||
        check.current?.verdict !== "fails" ||
        check.base?.verdict !== "passes")
    )
      reject(
        "unsupported obligation: regression needs base passing and current failing or distinct results for both versions",
      );
    if (
      check.current?.verdict === "passes" &&
      evaluation.judgment !== "optional" &&
      evaluation.judgment !== "invalid-proof"
    )
      reject("passing proof");
    if (
      evaluation.judgment === "optional" &&
      !evaluation.waivers?.length &&
      finding.proof.kind === "test" &&
      check.current?.verdict === "fails" &&
      check.base?.verdict === "passes"
    )
      reject(
        "a measured regression cannot be optional; verify the obligation or explain an invalid proof",
      );
    const problem = waiverProblem(evaluation.waivers, waivers, check);
    if (problem) reject(problem);
    if (
      evaluation.separation !== undefined &&
      (typeof evaluation.separation !== "string" ||
        (evaluation.separation &&
          (!nonEmpty(evaluation.separation) ||
            (!report.prior_duplicate && !report.prior_candidates?.length) ||
            evaluation.duplicate)))
    )
      reject(
        "invalid separation: give a reason only for a distinct prior duplicate or candidate",
      );
    if (evaluation.duplicate !== "" && !seen.has(evaluation.duplicate))
      reject(
        "unknown duplicate: use an earlier key in this batch or an empty string",
      );
    seen.add(key);
    if (
      !Array.isArray(evaluation.depends_on) ||
      evaluation.depends_on.some(
        (k) =>
          k === key ||
          (!keys.has(k) && !report.prior_dependencies?.includes(k)),
      )
    )
      reject(
        "unknown dependency: use other case keys or retained prior dependencies",
      );
    if (
      ![
        evaluation.fault?.path,
        evaluation.fault?.before,
        evaluation.fault?.after,
        evaluation.correction?.kind,
        evaluation.correction?.path,
        evaluation.correction?.content,
        evaluation.correction?.rule,
      ].every((v) => typeof v === "string")
    )
      reject("invalid verification request");
    if (phase === "verification" && requestsVerification(evaluation)) {
      unexecuted.push([i, evaluation]);
      continue;
    }
    if (
      evaluation.fault.path &&
      finding.proof.kind === "none" &&
      evaluation.correction.kind === "none"
    )
      reject("a targeted fault requires a proof for this case");
    const correctionError = proofUnaccepted(evaluation.correction);
    if (correctionError) reject("invalid correction: " + correctionError);
  }
  return unexecuted;
}

export function revisionOf(stage: Stage, index: number) {
  const { correction, fault } = stage.evaluations[index];
  return {
    correction: correction.kind === "none" ? undefined : correction,
    fault: fault.path ? fault : undefined,
  };
}

export const requiredJudgment = (value: unknown) =>
  value === "agreement" || value === "regression";
function priorityOf(
  judgment: Evaluation["judgment"],
  conflict: boolean,
  answered: boolean,
): Priority {
  if (conflict) return "pending";
  if (answered || requiredJudgment(judgment)) return "required";
  return judgment === "optional" ? "optional" : "pending";
}

export const openQuestion = (evaluation: {
  judgment?: unknown;
  question_answered?: unknown;
}) => evaluation.judgment === "human-decision" && !evaluation.question_answered;

const duplicateDecision = (
  evaluation: Evaluation,
  compareCitation: boolean,
) => ({
  expected:
    openQuestion(evaluation) && !evaluation.waivers.length
      ? undefined
      : evaluation.expected.trim(),
  quote:
    compareCitation || !requiredJudgment(evaluation.judgment)
      ? evaluation.quote
      : undefined,
  judgment: requiredJudgment(evaluation.judgment)
    ? "required"
    : evaluation.judgment,
  waivers: evaluation.waivers.map(({ round, key }) => ({ round, key })),
});

interface Conflicts {
  groups: Map<string, string>;
  disputed: Set<string>;
  possible: Map<string, Set<string>>;
}

function conflicts(
  { cases, evaluations }: Stage,
  unresolved = new Set<number>(),
  invalid = new Set<number>(),
  compareCitation = false,
): Conflicts {
  const groups = new Map<string, string>();
  const disputed = new Set<string>();
  const absentLeaders = new Map<string, string>();
  const originals = new Map<string, Evaluation>();
  for (const [i, { key }] of cases.entries()) {
    const a = evaluations[i];
    const prior = cases[i].prior_duplicate;
    const retained =
      prior &&
      !a.separation &&
      (groups.get(prior.key) ?? absentLeaders.getOrInsert(prior.key, key));
    const group = retained || (a.duplicate && groups.get(a.duplicate)) || key;
    groups.set(key, group);
    const original = originals.getOrInsert(group, a);
    const changedGroup =
      retained && a.duplicate && groups.get(a.duplicate) !== retained;
    const mismatch =
      original !== a &&
      !isDeepStrictEqual(
        duplicateDecision(original, compareCitation),
        duplicateDecision(a, compareCitation),
      );

    if (changedGroup || mismatch || invalid.has(i) || unresolved.has(i))
      disputed.add(group);
  }
  const possible = new Map<string, Set<string>>();
  for (const [i, { key, prior_candidates }] of cases.entries()) {
    const a = evaluations[i];
    const candidates = a.separation ? [] : [...(prior_candidates ?? [])];

    const group = groups.get(key)!;
    for (const candidate of candidates) {
      const other = groups.get(candidate);
      if (!other || other === group) continue;
      disputed.add(group);
      disputed.add(other);
      possible.getOrInsertComputed(group, () => new Set<string>()).add(other);
      possible.getOrInsertComputed(other, () => new Set<string>()).add(group);
    }
  }
  return { groups, disputed, possible };
}

export interface Assessment extends Record<string, unknown> {
  key: string;
  priority: Priority;
  measurement: string | string[];
  specification: string;
  confirmed: Evaluation[];
  missing: string[];
  question: string;
  identity: string;
  unverified?: boolean;
  needs_correction?: boolean;
  pending_corrections?: ProofField[];
  pending_faults?: Fault[];
  possible_duplicates?: string[];
  depends_on: string[];
  inherited?: Reference;
}

export function classify(
  stage: Stage,
  invalid = new Set<number>(),
  requests: [number, Evaluation][] = [],
  answered = new Set<string>(),
  compareCitation = false,
): Assessment[] {
  const { cases, evaluations } = stage;
  const corrections = cases.map((report, i) =>
    invalid.has(i)
      ? [...(report.pending_corrections ?? [])]
      : ([] as ProofField[]),
  );
  const faults = cases.map(({ pending_faults = [], fault, check }, i) => {
    if (!fault) return [...pending_faults];
    const remaining = pending_faults.filter(
      (change) => !isDeepStrictEqual(change, fault.change),
    );
    if (
      check.current?.verdict !== "passes" ||
      fault.result.verdict !== "fails" ||
      evaluations[i].judgment === "invalid-proof"
    )
      remaining.push(fault.change);
    return remaining;
  });
  for (const [i, evaluation] of requests) {
    if (
      evaluation.correction.kind !== "none" &&
      !corrections[i].some((proof) =>
        isDeepStrictEqual(proof, evaluation.correction),
      )
    )
      corrections[i].push(evaluation.correction);
    if (
      evaluation.fault.path &&
      !isDeepStrictEqual(cases[i].fault?.change, evaluation.fault) &&
      !faults[i].some((change) => isDeepStrictEqual(change, evaluation.fault))
    )
      faults[i].push(evaluation.fault);
  }
  const unexecuted = new Set(
    cases.keys().filter((i) => corrections[i].length || faults[i].length),
  );
  const { groups, disputed, possible } = conflicts(
    stage,
    unexecuted,
    invalid,
    compareCitation,
  );
  return cases.map(({ key, recheck, fault, prior_dependencies }, i) => {
    const a = evaluations[i];
    const identity = groups.get(key)!;
    const conflict = disputed.has(identity);
    const candidates = [...(possible.get(identity) ?? [])];
    const priority = priorityOf(a.judgment, conflict, answered.has(key));
    const waiver = !conflict && a.waivers[0];
    const inherited = waiver
      ? { round: waiver.round, key: waiver.key }
      : undefined;
    if (!inherited && priority === "optional" && recheck?.state === "open")
      throw Error("Unresolved open proof " + key);
    if (
      fault &&
      fault.result.verdict !== "fails" &&
      a.judgment !== "invalid-proof"
    )
      throw Error("Fault did not demonstrate detection " + key);

    return {
      key,
      priority,
      measurement: sealedMeasurementNotes(cases[i]),
      specification: a.quote,
      confirmed: [a],
      missing: a.missing,
      question: priority === "pending" && openQuestion(a) ? a.question : "",
      identity,
      ...(unexecuted.has(i) || invalid.has(i) ? { unverified: true } : {}),
      ...(invalid.has(i) || corrections[i].length
        ? { needs_correction: true }
        : {}),
      ...(corrections[i].length ? { pending_corrections: corrections[i] } : {}),
      ...(faults[i].length ? { pending_faults: faults[i] } : {}),
      ...(candidates.length ? { possible_duplicates: candidates } : {}),
      depends_on: [
        ...new Set([...a.depends_on, ...(prior_dependencies ?? [])]),
      ].filter((target) => groups.get(target) !== identity),
      ...(inherited ? { inherited } : {}),
    };
  });
}
