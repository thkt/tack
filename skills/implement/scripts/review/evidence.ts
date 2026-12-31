import { judgments } from "../prompts.ts";
import { isDeepStrictEqual } from "node:util";
import { nonEmpty, objectOf } from "../../../_lib/repository.ts";
import { sha256, SIDES, type Side } from "../launch/state.ts";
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

export interface Vote {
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

export type Pair = Record<Side, Vote[]>;
export interface Stage {
  phase: "initial" | "verification";
  cases: Report[];
  votes: Pair;
  trials?: Record<string, [Trial, Trial]>;
}
type Trial = { check: Treated; tested: Judgment | null };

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

export function verificationKeys({ cases, votes }: Stage) {
  const keys = new Set<string>();
  const links = new Map<string, Set<string>>();
  for (const [i, item] of cases.entries()) {
    const { key } = item;
    const pair = SIDES.map((side) => votes[side][i]);
    if (
      disagrees(votes, i) ||
      pair.some((v) => v.correction.kind !== "none" || v.fault.path)
    )
      keys.add(key);
    const related = [
      item.prior_duplicate?.key,
      ...(item.prior_candidates ?? []),
      ...(item.prior_dependencies ?? []),
      ...pair.flatMap((v) => [v.duplicate, ...v.depends_on]),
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

export function checkVotes(
  stage: Stage,
  context: string,
  lines: string[],
  waivers: WaiverSource[],
  confirmations: Reference[] = [],
  initial?: Stage,
) {
  const prior = initial && { initial, selected: verificationKeys(initial) };
  const requests = SIDES.flatMap((side) =>
    checkAssessment(
      side,
      stage.votes[side],
      stage,
      context,
      lines,
      waivers,
      confirmations,
      prior,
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
  prior?: { initial: Stage; selected: Set<string> },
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
    const reused =
      prior &&
      !prior.selected.has(key) &&
      isDeepStrictEqual(vote, prior.initial.votes[side][i]) &&
      isDeepStrictEqual(report, prior.initial.cases[i]);
    if (
      vote?.key !== key ||
      (!reused && vote.token !== tokenFor(context, phase, report))
    )
      reject("stale evidence: key or token mismatch");
    if (!judgments.includes(vote.judgment)) reject("invalid judgment");
    const missing = (
      ["occurrence", "expected", "observed", "impact", "verification"] as const
    ).find((field) => !nonEmpty(vote[field]));
    if (missing) reject(`${missing} requires nonempty evidence`);

    if (!Array.isArray(vote.missing) || !vote.missing.every(nonEmpty))
      reject("missing must list nonempty evidence gaps or be []");
    if (
      typeof vote.question !== "string" ||
      (vote.judgment === "human-decision") !== nonEmpty(vote.question)
    )
      reject(
        "question must be specific for human-decision votes and empty otherwise",
      );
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
      (vote.judgment !== "human-decision" ||
        !confirmations.some((ref) => ref.key === key))
    )
      reject(
        "Set question_answered to false unless a human answer resolves this key's human decision.",
      );
    const comparison = vote.comparison;
    const observed = comparison && comparison.method !== "none";
    if (observed && !nonEmpty(comparison.base))
      reject("invalid version comparison: missing base result");
    if (observed && !nonEmpty(comparison.current))
      reject("invalid version comparison: missing current result");
    if (
      observed &&
      (vote.judgment !== "regression" ||
        finding.proof.kind !== "none" ||
        !["measurement", "execution-path"].includes(comparison.method) ||
        comparison.base.trim() === comparison.current.trim() ||
        check.current !== null ||
        check.base !== null)
    )
      reject(
        "invalid version comparison: regression without proof needs distinct base and current results, otherwise use method none",
      );
    if (requiredJudgment(vote.judgment) && vote.missing.length)
      reject("unsupported obligation: missing evidence remains");
    if (
      vote.judgment === "agreement" &&
      !vote.quote &&
      (report.origin === "new" || !confirmations.some((ref) => ref.key === key))
    )
      reject("unsupported obligation: missing agreement quote");
    if (
      vote.judgment === "regression" &&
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
      vote.judgment !== "optional" &&
      vote.judgment !== "invalid-proof"
    )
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
    v.judgment,
    !!v.question_answered,
    v.duplicate,
    !!v.separation,
    v.quote,
    v.expected.trim(),
    v.depends_on.toSorted(),
    v.waivers.map(({ round, key }) => [round, key]),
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
export function requestOf({ votes }: Stage, index: number, side: Side) {
  const requests = [
    votes[side][index],
    votes[side === "self" ? "independent" : "self"][index],
  ];
  return {
    correction: requests.find((v) => v.correction.kind !== "none")?.correction,
    fault: requests.find((v) => v.fault.path)?.fault,
  };
}

function comparable({ check, tested }: Trial) {
  return (
    (check.current?.verdict === "passes" ||
      check.current?.verdict === "fails") &&
    (check.base?.verdict === "passes" || check.base?.verdict === "fails") &&
    (!tested ||
      (check.current.verdict === "passes" && tested.verdict === "fails"))
  );
}

export function revisionOf(stage: Stage, index: number) {
  if (competing(stage.votes, index)) {
    const trials = stage.trials?.[stage.cases[index].key];
    if (!trials || !trials.every(comparable))
      return { unresolved: true, correction: undefined, fault: undefined };
    const [a, b] = trials.map((t) => t.check);
    if (
      a.current?.verdict !== b.current?.verdict ||
      a.base?.verdict !== b.base?.verdict ||
      a.treatment !== b.treatment ||
      stage.votes.self[index].expected.trim() !==
        stage.votes.independent[index].expected.trim()
    )
      return { unresolved: true, correction: undefined, fault: undefined };
  }
  return { unresolved: false, ...requestOf(stage, index, "self") };
}

export const requiredJudgment = (value: unknown) =>
  value === "agreement" || value === "regression";
function priorityOf(
  judgment: Vote["judgment"],
  conflict: boolean,
  answered: boolean,
): Priority {
  if (conflict) return "pending";
  if (answered || requiredJudgment(judgment)) return "required";
  return judgment === "optional" ? "optional" : "pending";
}

const duplicateDecision = (vote: Vote, compareCitation: boolean) => ({
  expected:
    vote.judgment === "human-decision" &&
    !vote.question_answered &&
    !vote.waivers.length
      ? undefined
      : vote.expected.trim(),
  quote:
    compareCitation || !requiredJudgment(vote.judgment)
      ? vote.quote
      : undefined,
  judgment: requiredJudgment(vote.judgment) ? "required" : vote.judgment,
  waivers: vote.waivers.map(({ round, key }) => ({ round, key })),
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
  compareCitation = false,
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
      !isDeepStrictEqual(
        duplicateDecision(original, compareCitation),
        duplicateDecision(a, compareCitation),
      );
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
  compareCitation = false,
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
      SIDES.some((side) => votes[side][i].judgment === "invalid-proof")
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
    compareCitation,
  );
  return cases.map(({ key, recheck, fault, prior_dependencies }, i) => {
    const a = votes.self[i];
    const b = votes.independent[i];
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
      a.judgment !== "invalid-proof" &&
      b.judgment !== "invalid-proof"
    )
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
    else if (conflict && !invalid.has(i))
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
