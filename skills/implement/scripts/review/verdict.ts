import {
  firstByKey,
  items,
  findingKey,
  evaluationOf,
  resolveReview,
  effective,
  type Panel,
  type Confirmation,
  reviewReferences,
  trackedFrom,
} from "./findings.ts";
import { STATES } from "../prompts.ts";
import { isDeepStrictEqual } from "node:util";
import { basisOf, type Finding, type Treated } from "./treatments.ts";
import {
  validMeasurement,
  consistentRecheck,
  type Recheck,
  rerunByProof,
} from "./rechecks.ts";
import {
  type Assessment,
  checkStage,
  verdictChange,
  classify,
  revisionOf,
  type Report,
  type Stage,
} from "./evidence.ts";
import {
  SIDES,
  type Side,
  listOf,
  confirmation as digest,
} from "../launch/state.ts";
import { objectOf } from "../../../_lib/repository.ts";
import type { Judgment } from "../proof.ts";

type Item = Record<string, unknown>;
interface ReviewTarget extends Item {
  key: string;
  side: Side;
  locations: string[];
  condition: string;
  problem: string;
  action: string;
  reopened: { side: string; reason: unknown }[];
  basis: string;
  quote: unknown;
  proof: Finding["proof"];
  current: Judgment | null;
  base: Judgment | null;
  in_scope?: Treated["in_scope"];
  out_of_scope?: Treated["out_of_scope"];
  question?: unknown;
}

export function targetOf(
  key: string,
  side: Side,
  finding: Finding,
  check: Treated,
  assessment: Item,
): ReviewTarget {
  const { locations, condition, problem, action, proof } = finding;
  const { current, base, treatment, in_scope, out_of_scope } = check;
  const quote =
    assessment.specification || (check.quote_valid ? finding.quote : "");
  const observed =
    assessment.priority === "required" &&
    evaluationOf(assessment)?.judgment === "regression";
  const cited = treatment === "in-scope" ? treatment : quote && "quoted";
  const basis =
    cited || (basisOf(treatment) ?? (observed ? "observed" : "human"));
  return {
    key,
    side,
    locations,
    condition,
    problem,
    action,
    reopened: [],
    basis,
    quote,
    proof,
    current,
    base,
    ...(basis === "in-scope" && { in_scope, out_of_scope }),
    ...(assessment.priority === "pending" && { question: assessment.question }),
  };
}

export function previousMatches(previous: unknown[], keys: readonly unknown[]) {
  const remaining = new Set(keys);
  return (
    previous.every((value) => {
      const item = objectOf(value);
      return (
        typeof item?.key === "string" &&
        remaining.delete(item.key) &&
        STATES.includes(item.state)
      );
    }) && remaining.size === 0
  );
}

export const reportersOf = (record: Item): readonly Side[] =>
  "self" in record ? SIDES : ["independent"];

function checkMeasurements({ finding, check, fault, key, recheck }: Report) {
  if (
    recheck &&
    (recheck.key !== key ||
      !isDeepStrictEqual(check.current, recheck.current) ||
      (check.in_scope &&
        recheck.in_scope &&
        (!isDeepStrictEqual(check.in_scope, recheck.in_scope) ||
          !isDeepStrictEqual(check.out_of_scope, recheck.out_of_scope))))
  )
    throw Error("Contradictory recheck " + key);
  const kind = finding.proof.kind;
  if (
    !validMeasurement(kind, check.current) ||
    !validMeasurement(kind, check.base) ||
    (fault && (!fault.result || !validMeasurement(kind, fault.result)))
  )
    throw Error("Missing or contradictory measurement " + key);
}

type DependencyLink = {
  key: unknown;
  depends_on: string[];
  identity?: unknown;
};

type WatchResult = { key: string; state: "watch"; current: Judgment };
type Projection =
  | {
      dependency_links?: DependencyLink[];
      required: never[];
      rechecks: WatchResult[];
      verdict: "accepted";
    }
  | {
      dependency_links?: DependencyLink[];
      evidence: Assessment[];
      required: ReviewTarget[];
      pending: ReviewTarget[];
      rechecks: (Recheck | WatchResult)[];
      verdict: "accepted" | "rejected";
    };

const contextFields = [
  "pending_corrections",
  "pending_faults",
  "prior_candidates",
  "prior_duplicate",
  "prior_dependencies",
] as const;
const sameContext = (
  report: Report,
  source: Pick<Report, "key" | (typeof contextFields)[number]>,
) =>
  report.key === source.key &&
  contextFields.every((field) =>
    isDeepStrictEqual(report[field], source[field]),
  );

function checkedEvidence(
  panel: Panel,
  history: unknown[],
  { waivers, confirmations }: ReturnType<typeof reviewReferences>,
) {
  const { stages, lines, context } = panel;
  const [first, verified] = stages;
  if (
    stages.length > 2 ||
    (stages.length === 2 && verified?.phase !== "verification")
  )
    throw Error("Invalid verification stage");
  const invalid = new Set<number>();
  let requested = false;
  if (verified && verified.cases.length !== first.cases.length)
    throw Error("Incomplete verification");
  for (const [i, original] of first.cases.entries()) {
    const { correction, fault } = revisionOf(first, i);
    const changed =
      correction && !isDeepStrictEqual(correction, original.finding.proof);
    if (original.needs_correction && !changed) invalid.add(i);
    if (correction || fault) requested = true;
    if (!verified && original.fault?.change != null)
      throw Error("Verification target changed");
    if (!verified) continue;
    const actual = verified.cases[i];
    checkMeasurements(actual);
    if (
      !sameContext(actual, original) ||
      actual.needs_correction !== original.needs_correction ||
      !!actual.recheck !== !!original.recheck ||
      digest(actual.finding) !==
        digest({
          ...original.finding,
          proof: correction ?? original.finding.proof,
        }) ||
      actual.side !== original.side ||
      actual.origin !== original.origin ||
      digest(fault) !== digest(actual.fault?.change) ||
      (!changed &&
        (!isDeepStrictEqual(actual.check, original.check) ||
          !isDeepStrictEqual(actual.recheck, original.recheck)))
    )
      throw Error("Verification target changed");
  }
  if (requested !== !!verified) throw Error("Incorrect verification phase");
  const unexecuted = stages.flatMap((stage) =>
    checkStage(
      stage,
      context,
      lines,
      waivers,
      confirmations,
      stage === first ? undefined : first,
    ),
  );
  const last = verified ?? first;
  return classify(
    last,
    invalid,
    unexecuted,
    answeredKeys(last, history, confirmations),
    panel.version !== 2,
  );
}

function answeredKeys(
  last: Stage,
  history: unknown[],
  confirmations: Confirmation[],
) {
  const answered = new Set<string>();
  for (const { round, key, target } of confirmations) {
    const index = last.cases.findIndex((item) => item.key === key);
    if (index < 0) continue;
    const original = history
      .values()
      .map(objectOf)
      .find((record) => record?.round === round);
    const prior =
      original &&
      items(original, "evidence").find((entry) => entry.key === key);
    if (!prior || prior.unverified || prior.priority !== "pending") continue;
    if (verdictChange(target, last.cases[index].check)) continue;
    const evaluation = last.evaluations[index];
    const previous = evaluationOf(prior);
    if (
      evaluation.judgment === "human-decision" &&
      evaluation.question_answered &&
      previous &&
      (previous.judgment !== "invalid-proof" ||
        last.cases[index].finding.proof.kind === "none")
    )
      answered.add(key);
  }
  return answered;
}

function validateRecheck(
  { key, finding, check, recheck }: Report,
  original: Report,
  expected: Item | undefined,
) {
  const source =
    digest(finding.proof) === digest(original.finding.proof)
      ? expected
      : {
          key,
          proof: finding.proof,
          base: check.base,
          basis: check.treatment,
          in_scope: check.in_scope,
        };
  if (!source || !consistentRecheck(source, recheck!))
    throw Error("Inconsistent recheck " + key);
}

function retainedLinks(
  prior: ReturnType<typeof resolveReview>,
  present: ReadonlyMap<unknown, unknown>,
) {
  const links: DependencyLink[] = [];

  const leaders = new Map<unknown, unknown>();
  for (const key of present.keys()) leaders.getOrInsert(prior.group(key), key);
  for (const [key, { depends_on }] of prior.links) {
    if (present.has(String(key))) continue;
    const identity = leaders.get(prior.group(key)) ?? prior.group(key);
    if (key !== identity || depends_on.length)
      links.push({
        key,
        depends_on,
        ...(key !== identity ? { identity } : {}),
      });
  }
  return links.length ? { dependency_links: links } : {};
}

export function project(
  panel: Panel,
  history: unknown[],
  record: Item,
): Projection {
  const { stages } = panel;
  const issue = String(record.issue_digest);
  const references = reviewReferences(history, issue);
  const first = stages[0];
  const last = stages.at(-1)!;
  const previous = objectOf(history.at(-1));
  const prior = previous && resolveReview(previous);
  const trackedCases = prior ? trackedFrom(prior, issue) : [];
  const present = firstByKey(trackedCases);
  const silent = new Set<string>();
  for (const report of panel.monitored ?? []) {
    checkMeasurements(report);
    const source = present.get(report.key);
    if (
      source?.origin !== "watch" ||
      !source.passed ||
      silent.has(report.key) ||
      report.origin !== "watch" ||
      !isDeepStrictEqual(source.prior_duplicate, report.prior_duplicate) ||
      !isDeepStrictEqual(
        source.prior_dependencies,
        report.prior_dependencies,
      ) ||
      source.side !== report.side ||
      digest(source.finding) !== digest(report.finding) ||
      report.check.current?.verdict !== "passes" ||
      report.check.treatment !== "not-shown" ||
      !report.check.base ||
      report.recheck ||
      report.fault
    )
      throw Error("Invalid monitored result");
    silent.add(report.key);
  }
  const reporters = reportersOf(record);
  const expected = [
    ...trackedCases.filter((item) => !silent.has(item.key)),
    ...reporters.flatMap((side) => {
      const review = objectOf(record[side])!;
      return items(review, "findings").map((finding, i) => ({
        key: findingKey(Number(record.round), side, i),
        side,
        finding,
        origin: "new",
      }));
    }),
  ];
  const settled = new Set(
    first?.cases
      .filter((item) => item.recheck && item.recheck.state !== "unrunnable")
      .map((item) => item.key),
  );
  const judged = trackedCases
    .filter((item) => item.origin === "required" && !settled.has(item.key))
    .map((item) => item.key);
  const open = new Map<unknown, { side: Side; reason: unknown }[]>();
  for (const side of reporters) {
    const replies = items(objectOf(record[side])!, "previous");
    if (!previousMatches(replies, judged))
      throw Error("Incomplete or unexpected previous judgments");
    const unresolved = replies
      .values()
      .filter((reply) => reply.state === "open");
    for (const { key, reason } of unresolved)
      open.getOrInsertComputed(key, () => []).push({ side, reason });
  }
  const watches = [...(panel.monitored ?? []), ...(last?.cases ?? [])].flatMap(
    ({ origin, key, check }) =>
      origin === "watch" && check.current
        ? [{ key, state: "watch" as const, current: check.current }]
        : [],
  );
  const relations =
    prior?.record.issue_digest === issue ? retainedLinks(prior, present) : {};
  if (!expected.length && !stages.length && silent.size)
    return {
      ...relations,
      required: [],
      rechecks: watches,
      verdict: "accepted",
    };
  if (
    first?.phase !== "initial" ||
    expected.length !== first.cases.length ||
    expected.some(({ side, finding, origin }, i) => {
      const report = first.cases[i];
      return (
        !!report.needs_correction !==
          ("needs_correction" in expected[i] &&
            !!expected[i].needs_correction) ||
        !sameContext(report, expected[i]) ||
        side !== report.side ||
        origin !== report.origin ||
        digest(finding) !== digest(report.finding)
      );
    })
  )
    throw Error("Missing or altered report");
  const expectedChecks = firstByKey(
    rerunByProof(
      prior?.active.required ?? [],
      previous?.issue_digest !== issue,
    ),
  );
  for (const item of first.cases) {
    checkMeasurements(item);
    const source = expectedChecks.get(item.key);
    if (
      source
        ? !item.recheck || !consistentRecheck(source, item.recheck)
        : item.recheck
    )
      throw Error("Missing or contradictory recheck");
    if (item.origin !== "new") continue;
    const review = objectOf(record[item.side])!;
    if (
      digest(
        listOf(review, "treatments")[Number(item.key.split("-")[2]) - 1],
      ) !== digest(item.check)
    )
      throw Error("Changed observation");
  }
  const evidence = checkedEvidence(panel, history, references);
  const previouslyRequired = new Set(
    last.cases.some(
      (item, i) =>
        item.origin === "watch" && evidence[i].priority === "required",
    )
      ? references.period.flatMap((earlier) => {
          const active =
            earlier === prior?.record ? prior.active : effective(earlier);
          return active.required
            .filter((item) => !active.unverified.includes(item))
            .map((item) => item.key);
        })
      : [],
  );
  const required = [];
  const pending = [];
  const rechecks = [];
  for (const [index, report] of last.cases.entries()) {
    const { key, side, finding, check, origin, recheck } = report;
    const assessment = evidence[index];
    if (recheck) {
      validateRecheck(report, first.cases[index], expectedChecks.get(key));
      rechecks.push(recheck);
    }
    if (
      assessment.priority === "optional" &&
      (check.current?.verdict !== "passes" ||
        isDeepStrictEqual(finding.proof, first.cases[index].finding.proof)) &&
      open.has(key)
    )
      throw Error("Unresolved reviewer judgment " + key);
    if (assessment.priority === "optional") continue;
    const target = targetOf(key, side, finding, check, assessment);
    if (assessment.priority === "pending") pending.push(target);
    else if (
      (origin === "required" && !first.cases[index].needs_correction) ||
      (origin === "watch" && previouslyRequired.has(key))
    ) {
      const reopened =
        recheck?.state === "open"
          ? [{ side: "launch", reason: recheck.reason }]
          : (open.get(key) ?? []);
      required.push({
        ...target,
        reopened: reopened.length
          ? reopened
          : [{ side, reason: assessment.confirmed[0].verification }],
      });
    } else required.push(target);
  }
  const result = {
    ...relations,
    evidence,
    required,
    pending,
    rechecks: [...rechecks, ...watches],
  };
  const active = effective({ ...result, panel });
  return {
    ...result,
    verdict:
      active.required.length || active.pending.length ? "rejected" : "accepted",
  };
}
