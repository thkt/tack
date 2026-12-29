import { isDeepStrictEqual } from "node:util";
import {
  nonEmpty,
  objectOf,
  sha256,
  SIDES,
  type Side,
} from "../launch-state.ts";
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
  applies?: boolean;
  reason: string;
}

export interface Vote {
  key: string;
  token: string;
  current: string;
  base: string;
  quote: string;
  priority: Priority;
  support: "agreement" | "regression" | "none";
  comparison?: {
    method: "none" | "measurement" | "execution-path";
    base: string;
    current: string;
  };
  valid: boolean;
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

export type Pair = Record<Side, Vote[]>;
export interface Stage {
  phase: "initial" | "verification";
  cases: Report[];
  votes: Pair;
}

function sealedMeasurementNotes({ finding, check }: Report) {
  if (finding.proof.kind === "none")
    return "No executable proof supplied for either version";
  if (finding.proof.kind === "ast-grep")
    return "Static scan. Match ranges are recorded instead of executable coverage";
  return [check.current, check.base].map((outcome) => {
    if (outcome?.verdict === "unrunnable") return outcome.reason;
    return (
      outcome?.coverage_reason ??
      (outcome?.coverage?.length
        ? "see line coverage"
        : "line coverage unavailable")
    );
  });
}

export const tokenFor = (context: string, phase: string, report: Report) =>
  sha256(JSON.stringify([context, phase, report]));

type WaiverSource = Reference & { target?: Record<string, unknown> };

export function waiverChange(target: WaiverSource["target"], check: Treated) {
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
  if (choice?.applies !== undefined) {
    if (selected.length !== sources.length) return invalid;
    return sources.every(({ key, round }, i) => {
      const entry = selected[i];
      return (
        entry?.key === key &&
        entry.round === round &&
        typeof entry.applies === "boolean" &&
        nonEmpty(entry.reason)
      );
    })
      ? undefined
      : invalid;
  }
  if (selected.length !== 1 || !nonEmpty(choice?.reason)) return invalid;
  const source = sources.find(
    ({ key, round }) => key === choice.key && round === choice.round,
  );
  if (!source) return invalid;
  const change = waiverChange(source.target, check);
  if (change) return `waiver ${source.key} ${change}`;
}

export function checkVotes(
  stage: Stage,
  context: string,
  lines: string[],
  waivers: WaiverSource[],
  confirmations: Reference[] = [],
) {
  const requests = SIDES.flatMap((side) =>
    checkAssessment(
      side,
      stage.votes[side],
      stage,
      context,
      lines,
      waivers,
      confirmations,
    ),
  );
  for (const side of SIDES) {
    const problem = faultWithoutProof(side, stage);
    if (problem) throw Error(problem);
  }
  return requests;
}

export function faultWithoutProof(side: Side, stage: Stage) {
  const missing = stage.cases.find(
    (report, i) =>
      report.finding.proof.kind === "none" &&
      stage.votes[side][i].fault.path &&
      stage.phase === "initial" &&
      SIDES.every((role) => stage.votes[role][i].correction.kind === "none"),
  );
  if (missing)
    return `${side} ${missing.key}: a targeted fault requires a proof for this case`;
}

export function checkAssessment(
  side: Side,
  answers: Vote[],
  { cases, phase }: Pick<Stage, "cases" | "phase">,
  context: string,
  lines: string[],
  waivers: WaiverSource[],
  confirmations: Reference[],
): [number, Vote][] {
  const unexecuted: [number, Vote][] = [];
  const keys = new Set(cases.map((item) => item.key));
  const seen = new Set<string>();
  if (keys.size !== cases.length) throw Error("Duplicate case");
  if (!Array.isArray(answers) || answers.length !== cases.length)
    throw Error("Incomplete " + side + " assessment");
  for (const [i, report] of cases.entries()) {
    const vote = answers[i];
    const { key, check, finding } = report;
    const reject = (reason: string): never => {
      throw Error(side + " " + key + ": " + reason);
    };
    if (vote?.key !== key || vote.token !== tokenFor(context, phase, report))
      reject("stale evidence: key or token mismatch");
    const current = check.current?.verdict ?? "none";
    const base = check.base?.verdict ?? "none";
    if (vote.current !== current)
      reject(`current verdict mismatch: expected ${current}`);
    if (vote.base !== base) reject(`base verdict mismatch: expected ${base}`);
    if (!["required", "pending", "optional"].includes(vote.priority))
      reject("invalid priority");
    if (!["agreement", "regression", "none"].includes(vote.support))
      reject("invalid support");
    const missing = (
      ["occurrence", "expected", "observed", "impact", "verification"] as const
    ).find((field) => !nonEmpty(vote[field]));
    if (missing) reject(`${missing} requires nonempty evidence`);
    if (typeof vote.valid !== "boolean") reject("valid must be a boolean");
    if (!Array.isArray(vote.missing) || !vote.missing.every(nonEmpty))
      reject("missing must list nonempty evidence gaps or be []");
    if (
      typeof vote.question !== "string" ||
      (vote.priority === "pending") !== nonEmpty(vote.question)
    )
      reject("question must be specific for pending votes and empty otherwise");
    if (
      typeof vote.quote !== "string" ||
      (vote.quote && !lines.includes(vote.quote))
    )
      reject("quote must match a full citable line or be empty");
    if (
      vote.question_answered !== undefined &&
      typeof vote.question_answered !== "boolean"
    )
      reject("question_answered must be a boolean");
    if (
      vote.question_answered &&
      (vote.priority !== "pending" ||
        !vote.valid ||
        !confirmations.some((ref) => ref.key === key))
    )
      reject(
        "Set question_answered to false unless a human answer resolves this key's valid pending question.",
      );
    const comparison = vote.comparison;
    const observed = comparison && comparison.method !== "none";
    if (observed && !nonEmpty(comparison.base))
      reject("invalid version comparison: missing base result");
    if (observed && !nonEmpty(comparison.current))
      reject("invalid version comparison: missing current result");
    if (
      observed &&
      (vote.support !== "regression" ||
        finding.proof.kind !== "none" ||
        !["measurement", "execution-path"].includes(comparison.method) ||
        comparison.base.trim() === comparison.current.trim() ||
        check.current !== null ||
        check.base !== null)
    )
      reject(
        "invalid version comparison: regression without proof needs distinct base and current results, otherwise use method none",
      );
    if (vote.priority === "required") {
      if (!vote.valid) reject("unsupported obligation: invalid proof");
      if (vote.missing.length)
        reject("unsupported obligation: missing evidence remains");
      if (vote.support === "none") reject("unsupported obligation: no support");
      if (
        vote.support === "agreement" &&
        !vote.quote &&
        (report.origin === "new" ||
          !confirmations.some((ref) => ref.key === key))
      )
        reject("unsupported obligation: missing agreement quote");
      if (
        vote.support === "regression" &&
        !observed &&
        !(
          finding.proof.kind === "test" &&
          vote.current === "fails" &&
          vote.base === "passes"
        )
      )
        reject(
          "unsupported obligation: regression needs base passing and current failing or distinct results for both versions",
        );
    } else if (vote.support !== "none") reject("inconsistent priority");
    if (vote.valid && vote.current === "passes" && vote.priority !== "optional")
      reject("passing proof");
    const problem = waiverProblem(vote.waivers, waivers, check);
    if (problem) reject(problem);
    if (
      vote.separation !== undefined &&
      (typeof vote.separation !== "string" ||
        (vote.separation &&
          (!nonEmpty(vote.separation) ||
            (!report.prior_duplicate && !report.prior_candidates?.length) ||
            vote.duplicate)))
    )
      reject(
        "invalid separation: give a reason only for a distinct prior duplicate or candidate",
      );
    if (vote.duplicate !== "" && !seen.has(vote.duplicate))
      reject(
        "unknown duplicate: use an earlier key in this batch or an empty string",
      );
    seen.add(key);
    if (
      !Array.isArray(vote.depends_on) ||
      vote.depends_on.some(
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
        vote.fault?.path,
        vote.fault?.before,
        vote.fault?.after,
        vote.correction?.kind,
        vote.correction?.path,
        vote.correction?.content,
        vote.correction?.rule,
      ].every((v) => typeof v === "string")
    )
      reject("invalid verification request");
    if (phase === "initial") {
      const problem = proofUnaccepted(vote.correction);
      if (problem) reject("invalid correction: " + problem);
    } else if (vote.fault.path || vote.correction.kind !== "none")
      unexecuted.push([i, vote]);
  }
  return unexecuted;
}

const decision = (v: Vote) =>
  JSON.stringify([
    v.priority,
    v.valid,
    v.support,
    !!v.question_answered,
    v.duplicate,
    !!v.separation,
    v.quote,
    v.expected.trim(),
    v.depends_on.toSorted(),
    v.waivers.map(({ round, key, applies }) => [round, key, applies]),
  ]);

export function competing(votes: Pair, i: number) {
  const a = votes.self[i];
  const b = votes.independent[i];
  return (
    (a.correction.kind !== "none" &&
      b.correction.kind !== "none" &&
      !isDeepStrictEqual(a.correction, b.correction)) ||
    (!!a.fault.path && !!b.fault.path && !isDeepStrictEqual(a.fault, b.fault))
  );
}

export const disagrees = (votes: Pair, i: number) =>
  competing(votes, i) ||
  decision(votes.self[i]) !== decision(votes.independent[i]);
export const priorityOf = (a: Priority, b: Priority, conflict: boolean) =>
  conflict || a !== b ? "pending" : a;

export function revisionOf({ votes }: Stage, index: number) {
  if (competing(votes, index)) return { unresolved: true };
  const requests = SIDES.map((side) => votes[side][index]);
  return {
    unresolved: false,
    correction: requests.find((v) => v.correction.kind !== "none")?.correction,
    fault: requests.find((v) => v.fault.path)?.fault,
  };
}

export const differentOutcome = (a: Vote, b: Vote) =>
  a.quote !== b.quote || a.expected.trim() !== b.expected.trim();

const duplicateDecision = (vote: Vote) => ({
  expected:
    vote.priority === "pending" &&
    !vote.question_answered &&
    !vote.waivers.length
      ? undefined
      : vote.expected.trim(),
  quote: vote.quote,
  priority: vote.priority,
  valid: vote.valid,
  waivers: vote.waivers.map(({ round, key, applies }) => ({
    round,
    key,
    applies: applies ?? true,
  })),
});

interface Conflicts {
  groups: Map<string, string>;
  disputed: Set<string>;
  possible: Map<string, Set<string>>;
}

function conflicts(
  { cases, votes }: Stage,
  unresolved = new Set<number>(),
  invalid = new Set<number>(),
): Conflicts {
  const groups = new Map<string, string>();
  const disputed = new Set<string>();
  const absentLeaders = new Map<string, string>();
  const originals = new Map<string, Vote>();
  for (const [i, { key }] of cases.entries()) {
    const a = votes.self[i];
    const b = votes.independent[i];
    const prior = cases[i].prior_duplicate;
    const retained =
      prior &&
      !(a.separation && b.separation) &&
      (groups.get(prior.key) ?? absentLeaders.getOrInsert(prior.key, key));
    const group =
      retained ||
      (a.duplicate && a.duplicate === b.duplicate && groups.get(a.duplicate)) ||
      key;
    groups.set(key, group);
    const original = originals.getOrInsert(group, a);
    const changedGroup =
      retained && a.duplicate && groups.get(a.duplicate) !== retained;
    const mismatch =
      original !== a &&
      !isDeepStrictEqual(duplicateDecision(original), duplicateDecision(a));
    const fresh = changedGroup || disagrees(votes, i);
    if (fresh || mismatch || invalid.has(i) || unresolved.has(i))
      disputed.add(group);
  }
  const possible = new Map<string, Set<string>>();
  for (const [i, { key, prior_candidates }] of cases.entries()) {
    const a = votes.self[i];
    const b = votes.independent[i];
    const candidates =
      a.separation && b.separation ? [] : [...(prior_candidates ?? [])];
    if (a.duplicate !== b.duplicate) candidates.push(a.duplicate, b.duplicate);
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
  confirmed: Vote[];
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

export function consensus(
  stage: Stage,
  unresolved = new Set<number>(),
  invalid = new Set<number>(),
  requests: [number, Vote][] = [],
  answered = new Set<string>(),
): Assessment[] {
  const { cases, votes } = stage;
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
      !SIDES.every((side) => votes[side][i].valid)
    )
      remaining.push(fault.change);
    return remaining;
  });
  for (const [i, vote] of requests) {
    if (
      vote.correction.kind !== "none" &&
      !corrections[i].some((proof) => isDeepStrictEqual(proof, vote.correction))
    )
      corrections[i].push(vote.correction);
    if (
      vote.fault.path &&
      !isDeepStrictEqual(cases[i].fault?.change, vote.fault) &&
      !faults[i].some((change) => isDeepStrictEqual(change, vote.fault))
    )
      faults[i].push(vote.fault);
  }
  const unexecuted = new Set(
    cases.keys().filter((i) => corrections[i].length || faults[i].length),
  );
  const { groups, disputed, possible } = conflicts(
    stage,
    unresolved.union(unexecuted),
    invalid,
  );
  return cases.map(({ key, recheck, fault, prior_dependencies }, i) => {
    const a = votes.self[i];
    const b = votes.independent[i];
    const identity = groups.get(key)!;
    const conflict = disputed.has(identity);
    const candidates = [...(possible.get(identity) ?? [])];
    const priority =
      !conflict && answered.has(key)
        ? "required"
        : priorityOf(a.priority, b.priority, conflict);
    const waiver = !conflict && a.waivers.find((w) => w.applies !== false);
    const inherited = waiver
      ? { round: waiver.round, key: waiver.key }
      : undefined;
    if (
      !inherited &&
      priority === "optional" &&
      (recheck?.state === "open" || !a.valid)
    )
      throw Error("Unresolved open proof " + key);
    if (fault && fault.result.verdict !== "fails" && a.valid && b.valid)
      throw Error("Fault did not demonstrate detection " + key);
    const questions = [...new Set([a.question, b.question].filter(nonEmpty))];
    if (
      fault &&
      faults[i].some((change) => isDeepStrictEqual(change, fault.change))
    )
      questions.push(
        "Can the proof pass normally and detect the requested fault?",
      );
    else if (unexecuted.has(i))
      questions.push(
        "The requested verification has not run. Which proof or targeted fault must be verified?",
      );
    else if (invalid.has(i))
      questions.push(
        "The invalid proof still needs correction and verification. What demonstrates the implementation failure?",
      );
    else if (unresolved.has(i))
      questions.push(
        "The reviewers did not agree on a proof correction or targeted fault. Which check applies?",
      );
    else if (candidates.length)
      questions.push(
        "Is this the same issue as " +
          candidates.join(", ") +
          "? Which outcome applies?",
      );
    else if (conflict)
      questions.push(
        "Reviewers disagree about " +
          cases[i].finding.condition +
          ". Which interpretation applies?",
      );
    const question = questions.join(" / ");
    return {
      key,
      priority,
      measurement: sealedMeasurementNotes(cases[i]),
      specification: a.quote === b.quote ? a.quote : "",
      confirmed: [a, b],
      missing: [...new Set([...a.missing, ...b.missing])],
      question: priority === "pending" ? question : "",
      identity,
      ...(unexecuted.has(i) || unresolved.has(i) || invalid.has(i)
        ? { unverified: true }
        : {}),
      ...(invalid.has(i) || corrections[i].length
        ? { needs_correction: true }
        : {}),
      ...(corrections[i].length ? { pending_corrections: corrections[i] } : {}),
      ...(faults[i].length ? { pending_faults: faults[i] } : {}),
      ...(candidates.length ? { possible_duplicates: candidates } : {}),
      depends_on: [
        ...new Set([
          ...a.depends_on,
          ...b.depends_on,
          ...(prior_dependencies ?? []),
        ]),
      ].filter((target) => groups.get(target) !== identity),
      ...(inherited ? { inherited } : {}),
    };
  });
}
