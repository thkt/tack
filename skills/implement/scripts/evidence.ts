import { isDeepStrictEqual } from "node:util";
import { citedTextOf } from "../../_lib/issue.ts";
import { nonEmpty, sha256, SIDES, type Side } from "./launch-state.ts";
import type { Fault, Judgment } from "./proof.ts";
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
    prior: ReturnType<typeof duplicateDecision>[];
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
  applies: boolean;
  reason: string;
}

export interface Vote {
  key: string;
  token: string;
  current: string;
  base: string;
  quote: string;
  priority: Priority;
  improvement?: {
    kind: "none" | "design" | "performance";
    basis: string;
    preserve: string;
  };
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
  new_question?: string;
  duplicate: string;
  separation?: string;
  depends_on: string[];
  waivers: Waiver[];
  correction: ProofField;
  fault: Fault;
}

export type Pair = Record<Side, Vote[]>;
export interface Stage {
  phase: "initial" | "verification" | "reconsider";
  cases: Report[];
  votes: Pair;
}

export function measurementNotes({ finding, check }: Report) {
  if (finding.proof.kind === "none")
    return "No executable proof supplied for either version";
  if (finding.proof.kind === "ast-grep")
    return "Static scan. Match ranges are recorded instead of executable coverage";
  return [check.current, check.base].map((outcome) =>
    outcome?.verdict === "unrunnable"
      ? outcome.reason
      : (outcome?.coverage_reason ??
        (outcome?.coverage?.length
          ? "see line coverage"
          : "line coverage unavailable")),
  );
}

export const tokenFor = (context: string, phase: string, report: Report) =>
  sha256(JSON.stringify([context, phase, report]));

export function checkVotes(
  stage: Stage,
  context: string,
  lines: string[],
  waivers: Reference[],
  confirmations: Reference[] = [],
  proposals?: Stage,
  discarded?: ReadonlySet<number>,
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
      proposals,
      discarded,
    ),
  );
  for (const side of SIDES) {
    const problem = faultWithoutProof(side, stage, proposals, discarded);
    if (problem) throw Error(problem);
  }
  return requests;
}

const canRevise = (
  phase: Stage["phase"],
  proposals: Stage | undefined,
  i: number,
) =>
  phase === "initial" ||
  (phase === "reconsider" && proposals && competing(proposals.votes, i));

export function faultWithoutProof(
  side: Side,
  stage: Stage,
  proposals?: Stage,
  discarded?: ReadonlySet<number>,
) {
  for (const [i, report] of stage.cases.entries()) {
    if (
      report.finding.proof.kind !== "none" ||
      !stage.votes[side][i].fault.path
    )
      continue;
    if (discarded?.has(i) || !canRevise(stage.phase, proposals, i)) continue;
    if (SIDES.every((role) => stage.votes[role][i].correction.kind === "none"))
      return (
        side +
        " " +
        report.key +
        ": a targeted fault requires a proof for this case"
      );
  }
}

export function checkAssessment(
  side: Side,
  answers: Vote[],
  { cases, phase }: Pick<Stage, "cases" | "phase">,
  context: string,
  lines: string[],
  waivers: Reference[],
  confirmations: Reference[],
  proposals?: Stage,
  discarded?: ReadonlySet<number>,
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
    if (vote.current !== (check.current?.verdict ?? "none"))
      reject("current verdict mismatch");
    if (vote.base !== (check.base?.verdict ?? "none"))
      reject("base verdict mismatch");
    if (
      !["required", "pending", "optional"].includes(vote.priority) ||
      !["agreement", "regression", "none"].includes(vote.support) ||
      ![
        vote.occurrence,
        vote.expected,
        vote.observed,
        vote.impact,
        vote.verification,
      ].every(nonEmpty) ||
      typeof vote.valid !== "boolean" ||
      typeof vote.question !== "string" ||
      !Array.isArray(vote.missing) ||
      !vote.missing.every(nonEmpty) ||
      (vote.priority === "pending") !== nonEmpty(vote.question) ||
      typeof vote.quote !== "string" ||
      (vote.quote && !lines.includes(citedTextOf(vote.quote)))
    )
      reject("invalid evidence or quotation");
    if (
      vote.new_question !== undefined &&
      (typeof vote.new_question !== "string" ||
        (vote.new_question !== "" &&
          (!nonEmpty(vote.new_question) ||
            vote.priority !== "pending" ||
            !confirmations.some((ref) => ref.key === key))))
    )
      reject("invalid confirmation response");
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
    if (
      !Array.isArray(vote.waivers) ||
      vote.waivers.length !== waivers.length ||
      waivers.some(({ round, key }, j) => {
        const decision = vote.waivers[j];
        return (
          !decision ||
          decision.round !== round ||
          decision.key !== key ||
          !nonEmpty(decision.reason) ||
          typeof decision.applies !== "boolean"
        );
      })
    )
      reject("missing or invalid waiver reference");
    if (
      vote.separation !== undefined &&
      (typeof vote.separation !== "string" ||
        (vote.separation &&
          (!nonEmpty(vote.separation) ||
            (!report.prior_duplicate && !report.prior_candidates?.length) ||
            vote.duplicate)))
    )
      reject("invalid separation");
    if (vote.duplicate !== "" && !seen.has(vote.duplicate))
      reject("unknown duplicate");
    seen.add(key);
    if (
      !Array.isArray(vote.depends_on) ||
      vote.depends_on.some(
        (k) =>
          k === key ||
          (!keys.has(k) && !report.prior_dependencies?.includes(k)),
      )
    )
      reject("unknown dependency");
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
    if (canRevise(phase, proposals, i)) {
      if (discarded?.has(i)) continue;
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
    !!v.new_question,
    v.duplicate,
    !!v.separation,
    citedTextOf(v.quote),
    v.expected.trim(),
    v.depends_on.toSorted(),
    v.waivers.map((w) => w.applies),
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

export const needsProposalExchange = (first: Stage) =>
  first.cases.some((_, i) => competing(first.votes, i));

export function revisionOf(first: Stage, index: number, exchange: Stage) {
  const conflict = competing(first.votes, index);
  const votes = conflict ? exchange.votes : first.votes;
  const requests = SIDES.map((side) => votes[side][index]);
  const [a, b] = requests;
  const correction = requests.find(
    (v) => v.correction.kind !== "none",
  )?.correction;
  const fault = requests.find((v) => v.fault.path)?.fault;
  if (
    conflict &&
    (!isDeepStrictEqual(a.correction, b.correction) ||
      !isDeepStrictEqual(a.fault, b.fault) ||
      (!correction &&
        SIDES.some(
          (side) => first.votes[side][index].correction.kind !== "none",
        )) ||
      (!fault && SIDES.some((side) => first.votes[side][index].fault.path)))
  )
    return { unresolved: true };
  return { correction, fault, unresolved: false };
}

export const differentOutcome = (a: Vote, b: Vote) =>
  citedTextOf(a.quote) !== citedTextOf(b.quote) ||
  a.expected.trim() !== b.expected.trim();

export const duplicateDecision = (vote: Vote) => ({
  expected: vote.expected.trim(),
  quote: citedTextOf(vote.quote),
  priority: vote.priority,
  valid: vote.valid,
  waivers: vote.waivers.map(({ round, key, applies }) => ({
    round,
    key,
    applies,
  })),
});

interface Conflicts {
  groups: Map<string, string>;
  disputed: Set<string>;
  exchange: boolean;
  possible: Map<string, Set<string>>;
}

function conflicts(
  { cases, votes }: Stage,
  unresolved = new Set<number>(),
  invalid = new Set<number>(),
): Conflicts {
  const groups = new Map<string, string>();
  const disputed = new Set<string>();
  let exchange = false;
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
    const pair = [duplicateDecision(original), duplicateDecision(a)];
    const mismatch = !isDeepStrictEqual(pair[0], pair[1]);
    const fresh = changedGroup || disagrees(votes, i);
    const held = retained && isDeepStrictEqual(pair, prior?.prior);
    if (fresh || (mismatch && !held)) exchange = true;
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
  return { groups, disputed, exchange, possible };
}

export const exchangeNeeded = (stages: Stage[]) =>
  stages
    .slice(stages.findLastIndex((stage) => stage.phase === "reconsider") + 1)
    .some((stage) => conflicts(stage).exchange);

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
  const unexecuted = new Set<number>();
  corrections.forEach((changes, i) => {
    if (changes.length) unexecuted.add(i);
  });
  faults.forEach((changes, i) => {
    if (changes.length) unexecuted.add(i);
  });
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
    const waiver = !conflict && a.waivers.find((w) => w.applies);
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
      measurement: measurementNotes(cases[i]),
      specification:
        citedTextOf(a.quote) === citedTextOf(b.quote) ? a.quote : "",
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
export function evidenceSeal(
  finding: unknown,
  check: unknown,
  entry: Record<string, unknown>,
) {
  const {
    priority,
    confirmed,
    missing,
    question,
    identity,
    facts,
    specification,
  } = entry;
  return sha256(
    JSON.stringify([
      finding,
      check,
      priority,
      confirmed,
      missing,
      question,
      identity,
      facts,
      specification,
    ]),
  );
}
