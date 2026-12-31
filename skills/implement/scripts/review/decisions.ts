import {
  firstByKey,
  items,
  findingKey,
  lacksProof,
  evaluationOf,
  findingAction,
  resolveReview,
  effective,
  type Panel,
  reviewHistory,
  type Confirmation,
  reviewReferences,
  tracked,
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
  openQuestion,
  classify,
  revisionOf,
  type Report,
  type Stage,
} from "./evidence.ts";
import { readJson, treeHash } from "../../../_lib/gate.ts";
import {
  SIDES,
  type Side,
  lastOf,
  listOf,
  type Prepared,
  sha256,
  writeLaunch,
  launchStorage,
  reviewFields,
  projectedReviews,
  preparedAt,
} from "../launch/state.ts";
import { agreedIssueOf } from "../launch/issue.ts";
import {
  guide,
  type Problem,
  type Result,
  resumeWith,
  stopped,
} from "../launch/recovery.ts";
import { nonEmpty, objectOf } from "../../../_lib/repository.ts";
import type { Judgment } from "../proof.ts";

type Item = Record<string, unknown>;
const digest = (...values: unknown[]) => sha256(JSON.stringify(values));

export const decisionHistory = (previous: unknown, review: Item) => {
  const last = objectOf(previous);
  const { decision_history: _, decisions: _decisions, ...original } = review;
  return last?.decisions || last?.decision_history
    ? { decision_history: digest(last, original) }
    : {};
};

const scopeOf = (worktree: string, stored: Item, record: Item) => [
  worktree,
  stored.repository,
  stored.issue,
  record.issue_digest,
  record.round,
  record.tree,
];

export function decisionTarget(worktree: string, stored: Item, record: Item) {
  return digest(scopeOf(worktree, stored, record), record);
}

interface ReviewTarget extends Item {
  key: string;
  side: Side;
  location: string;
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
  const { location, condition, problem, action, proof } = finding;
  const { current, base, treatment, in_scope, out_of_scope } = check;
  const quote =
    assessment.specification || (check.quote_valid ? finding.quote : "");
  const observed =
    assessment.priority === "required" &&
    evaluationOf(assessment)?.judgment === "regression";
  const basis =
    treatment === "in-scope"
      ? treatment
      : quote
        ? "quoted"
        : (basisOf(treatment) ?? (observed ? "observed" : "human"));
  return {
    key,
    side,
    location,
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

function validPeriods(stored: Item, reviews: unknown[]) {
  if (stored.agreement_changes === undefined) return true;
  if (!Array.isArray(stored.agreement_changes)) return false;
  let start = 0;
  let reads = 0;
  let current: unknown;
  for (const change of items(stored, "agreement_changes")) {
    const { after, issue_digest, rereads } = change;
    if (
      typeof after !== "number" ||
      !Number.isSafeInteger(after) ||
      after < 1 ||
      after < start ||
      after > reviews.length ||
      typeof rereads !== "number" ||
      !Number.isSafeInteger(rereads) ||
      rereads < reads ||
      rereads > listOf(stored, "rereads").length ||
      !nonEmpty(issue_digest)
    )
      return false;
    if (!start) {
      current = objectOf(reviews[after - 1])?.issue_digest;
    } else if (
      reviews
        .slice(start, after)
        .some((r) => objectOf(r)?.issue_digest !== current)
    )
      return false;
    if (!nonEmpty(current) || current === issue_digest) return false;
    start = after;
    reads = rereads;
    current = issue_digest;
  }
  return (
    !start ||
    ((stored.issue_digest === undefined || current === stored.issue_digest) &&
      reviews.slice(start).every((r) => objectOf(r)?.issue_digest === current))
  );
}

const reportersOf = (record: Item): readonly Side[] =>
  "self" in record ? SIDES : ["independent"];

function hasReviews(record: Item) {
  return reportersOf(record).every((side) => {
    const review = objectOf(record[side]);
    return (
      Array.isArray(review?.findings) &&
      Array.isArray(review.treatments) &&
      review.findings.length === review.treatments.length
    );
  });
}

export function decisionProblem(
  worktree: string,
  stored: Item,
): Problem | null {
  const reviews = listOf(stored, "reviews");
  if (projectedReviews in stored && !stored[projectedReviews])
    return {
      reason: "review-inconsistent",
      detail: "Cannot reconstruct the saved review.",
    };
  if (!validPeriods(stored, reviews))
    return {
      reason: "review-inconsistent",
      detail: "Invalid agreement change history",
    };
  if (stored.trial !== undefined || stored.trial_seal !== undefined)
    return {
      reason: "review-inconsistent",
      detail: "Unsupported repair trial.",
    };
  for (const repair of items(stored, "repairs")) {
    const review = objectOf(reviews[Number(repair.review_round) - 1]);
    const targets =
      review && effective(review).repairable.map((entry) => entry.key);
    if (
      !review ||
      review.round !== repair.review_round ||
      !targets?.length ||
      !isDeepStrictEqual(targets, repair.targets)
    )
      return {
        reason: "review-inconsistent",
        detail:
          "Invalid repair targets for review round " + repair.review_round,
      };
  }
  return replayReviews(worktree, stored, reviews);
}

function validStoredPanel(worktree: string, stored: Item, record: Item) {
  if (
    !(projectedReviews in stored) ||
    record.empty_seal !== undefined ||
    !hasReviews(record)
  )
    return false;
  const {
    decisions: _,
    decision_history: _history,
    panel_seal,
    ...original
  } = record;
  const stage = (record.panel as Panel).stages.at(-1);
  if (stage && "votes" in stage) {
    const { self, independent } = stage.votes as Record<Side, Item[]>;
    original.evidence = items(original, "evidence").map((entry, i) => ({
      ...entry,
      confirmed: [self[i], independent[i]],
    }));
  }
  return panel_seal === sealPanel(worktree, stored, original);
}

function replayReviews(
  worktree: string,
  stored: Item,
  reviews: unknown[],
  start = 0,
): Problem | null {
  for (let index = start; index < reviews.length; index++) {
    const record = objectOf(reviews[index]) ?? {};
    const bad = {
      reason: "review-inconsistent",
      detail:
        "Invalid evidence or human decision in review round " + record.round,
    };
    if (
      record.decision_history !==
      decisionHistory(reviews[index - 1], record).decision_history
    )
      return bad;
    if (
      !Array.isArray(record.required) ||
      !nonEmpty(record.tree) ||
      !nonEmpty(record.verdict)
    )
      return bad;
    const valid =
      record.panel !== undefined || record.panel_seal !== undefined
        ? validStoredPanel(worktree, stored, record)
        : validEmptyReview(worktree, stored, record) &&
          (!objectOf(reviews[index - 1])?.panel ||
            !tracked(
              objectOf(reviewHistory(stored, index).at(-1)),
              String(record.issue_digest),
            ).length);
    if (!valid) return bad;
    if (record.decisions !== undefined) {
      if (!Array.isArray(record.decisions) || !record.decisions.length)
        return bad;
      const { decisions: _, ...replay } = record;
      const applied: Item[] = [];
      for (const decision of items(record, "decisions")) {
        if (
          !validDecision(replay, decision) ||
          decision.target !== decisionTarget(worktree, stored, replay) ||
          decision.seal !==
            digest(
              decision.target,
              decision.key,
              decision.judgment,
              decision.reason,
            )
        )
          return bad;
        applied.push(decision);
        replay.decisions = applied;
      }
    }
  }
  return null;
}

function validDecision(record: Item, { judgment, key, reason }: Item) {
  if (!nonEmpty(reason) || !nonEmpty(key)) return false;
  if (judgment !== "require" && judgment !== "waive") return false;
  const {
    active: { required, pending },
    group,
    assessments,
  } = resolveReview(record);
  if (judgment === "require") {
    const selected = group(key);
    const conflicts = new Set([
      selected,
      ...assessments
        .filter((entry) => group(entry.key) === selected)
        .flatMap((entry) => listOf(entry, "possible_duplicates").map(group)),
    ]);
    if (required.some((item) => conflicts.has(group(item.key)))) return false;
  }
  const targets = judgment === "require" ? pending : [...required, ...pending];
  return targets.filter((item) => item.key === key).length === 1;
}

export function pendingProblem(pending: Item[], record: Item): Problem | null {
  if (!pending.length) return null;
  const evidence = firstByKey(items(record, "evidence"));
  const gaps = pending.map(({ key, problem, question }) => {
    const entry = evidence.get(key) ?? {};
    const { judgment, expected, verification, question_answered } =
      evaluationOf(entry) ?? {};
    return {
      key,
      problem,
      judgment,
      expected,
      verification,
      question_answered,
      question: question || undefined,
      missing: entry.missing,
      possible_duplicates: entry.possible_duplicates,
      unverified: !!lacksProof(entry),
    };
  });
  return {
    reason: "review-pending",
    detail: gaps.map((gap) => JSON.stringify(gap)).join("\n"),
    next: gaps.some((gap) => !gap.unverified && openQuestion(gap))
      ? guide("ask", "finding-decision")
      : guide("report", "verification-incomplete"),
  };
}

export function decide(
  { gate, launch, launchPath, stored }: Prepared,
  target: string,
  key: string,
  judgment: string,
  reason: string,
): Result {
  const fail = stopped.bind(null, "decide");
  const record = lastOf(stored, "reviews");
  if (
    !record ||
    lastOf(stored, "agreement_changes")?.after === record.round ||
    target !== decisionTarget(gate.root, stored, record) ||
    record.issue_digest !== launch.issue_digest ||
    lastOf(stored, "repairs")?.review_round === record.round ||
    !nonEmpty(record.tree) ||
    treeHash(gate.root) !== record.tree
  )
    return fail({
      reason: "review-stale",
      detail:
        "The worktree, Issue, agreement, round or reviewed tree changed. Inspect the current review.",
    });
  const decision = {
    target,
    key,
    judgment,
    reason,
    seal: digest(target, key, judgment, reason),
  };
  if (!validDecision(record, decision))
    return fail({
      reason: "invalid-decision",
      detail:
        "Choose one active key, require for pending or waive for a non-violation, and a nonblank reason.",
    });
  const agreed = agreedIssueOf(launch, gate.root);
  if ("reason" in agreed) return fail(agreed);
  if (
    digest(readJson(launchPath)) !== digest(launchStorage(stored)) ||
    treeHash(gate.root) !== record.tree
  )
    return fail({
      reason: "review-stale",
      detail: "The review or worktree changed while checking the Issue.",
    });
  const updated = {
    ...record,
    decisions: [...items(record, "decisions"), decision],
  };
  const reviews = listOf(stored, "reviews").with(-1, updated);
  writeLaunch(launchPath, { ...stored, reviews });
  const active = effective(updated);
  if (findingAction(active) === "pending")
    return {
      action: "decide",
      ok: true,
      ...pendingProblem(active.pending, updated),
    };
  return {
    action: "decide",
    ok: true,
    next: resumeWith(gate.root, "decision-recorded"),
  };
}

function validEmptyReview(worktree: string, stored: Item, record: Item) {
  if (
    !hasReviews(record) ||
    record.verdict !== "accepted" ||
    !isDeepStrictEqual(record.required, []) ||
    !isDeepStrictEqual(record.rechecks, [])
  )
    return false;
  for (const side of reportersOf(record)) {
    const reply = objectOf(record[side]);
    if (
      !reply ||
      !Array.isArray(reply.previous) ||
      reply.previous.length !== 0 ||
      !isDeepStrictEqual(reply.findings, [])
    )
      return false;
  }
  return record.empty_seal === panelContext(worktree, stored, record);
}

export function panelContext(worktree: string, stored: Item, record: Item) {
  const {
    empty_seal: _,
    decision_history: _history,
    decisions: _decisions,
    ...original
  } = record;
  return sealPanel(worktree, stored, original);
}

export const sealPanel = (worktree: string, stored: Item, record: Item) =>
  digest(scopeOf(worktree, stored, record), stored.base, record);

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

function savedPanel(panel: Panel): Panel {
  if (panel.stages.every((stage) => Array.isArray(stage.evaluations)))
    return panel;
  const stages = panel.stages.map((stage) => {
    const { self, independent } = (
      stage as unknown as { votes: Record<Side, Record<string, unknown>[]> }
    ).votes;
    const outcome = ({
      verification: _verification,
      occurrence: _occurrence,
      observed: _observed,
      impact: _impact,
      ...fields
    }: Item) => fields;
    if (
      "trials" in stage ||
      !isDeepStrictEqual(self.map(outcome), independent.map(outcome))
    )
      throw Error("Unresolved earlier evaluation");
    return {
      ...stage,
      evaluations: independent as unknown as Stage["evaluations"],
    };
  });
  return { ...panel, stages };
}

function projectedReview(source: Item, stored: Item, index?: number) {
  const projection =
    source.panel === undefined
      ? { verdict: "accepted", required: [], rechecks: [] }
      : project(
          savedPanel(source.panel as Panel),
          reviewHistory(stored, index),
          source,
        );
  return { ...source, ...projection };
}

export function restoreReviews(stored: Item) {
  const reviews = listOf(stored, "reviews");
  Object.assign(stored, { [projectedReviews]: true });
  for (const [index, value] of reviews.entries()) {
    const record = objectOf(value);
    if (!record) continue;
    if (reviewFields.some((field) => field in record)) {
      Object.assign(stored, { [projectedReviews]: false });
      return;
    }
    if (!record.empty_seal && !record.panel) continue;
    const {
      panel_seal: _,
      empty_seal: _empty,
      decision_history: _history,
      decisions: _decisions,
      ...source
    } = record;
    try {
      reviews[index] = {
        ...projectedReview(source, stored, index),
        ...record,
      };
    } catch {
      Object.assign(stored, { [projectedReviews]: false });
      return;
    }
  }
}

export function reviewedAt(worktree: string) {
  const prepared = preparedAt(worktree);
  if (prepared) restoreReviews(prepared.stored);
  return prepared;
}

export function appendReview(
  worktree: string,
  stored: Item,
  source: Item,
  panel?: Panel,
) {
  const earlier = listOf(stored, "reviews") as Item[];
  const record = projectedReview(panel ? { ...source, panel } : source, stored);
  const sealed = panel
    ? { ...record, panel_seal: sealPanel(worktree, stored, record) }
    : { ...record, empty_seal: panelContext(worktree, stored, record) };
  const saved: Item = { ...sealed, ...decisionHistory(earlier.at(-1), sealed) };
  const updated = {
    ...stored,
    reviews: [...earlier, saved],
  };
  const problem =
    panel && hasReviews(record) && nonEmpty(source.tree)
      ? null
      : replayReviews(worktree, updated, updated.reviews, earlier.length);
  return { updated, saved, problem };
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
  const expected = [
    ...trackedCases.filter((item) => !silent.has(item.key)),
    ...reportersOf(record).flatMap((side) => {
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
  for (const side of reportersOf(record)) {
    if (!previousMatches(listOf(objectOf(record[side])!, "previous"), judged))
      throw Error("Incomplete or unexpected previous judgments");
  }
  const watches = [...(panel.monitored ?? []), ...(last?.cases ?? [])].flatMap(
    ({ origin, key, check }) =>
      origin === "watch" && check.current
        ? [{ key, state: "watch" as const, current: check.current }]
        : [],
  );
  const links: DependencyLink[] = [];
  if (prior?.record.issue_digest === issue) {
    const leaders = new Map<unknown, unknown>();
    for (const key of present.keys())
      leaders.getOrInsert(prior.group(key), key);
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
  }
  const relations: { dependency_links?: DependencyLink[] } = links.length
    ? { dependency_links: links }
    : {};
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
    if (item.origin === "new") {
      const review = objectOf(record[item.side])!;
      if (
        digest(
          listOf(review, "treatments")[Number(item.key.split("-")[2]) - 1],
        ) !== digest(item.check)
      )
        throw Error("Changed observation");
    }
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
      const original = first.cases[index];
      const source =
        digest(finding.proof) === digest(original.finding.proof)
          ? expectedChecks.get(key)
          : {
              key,
              proof: finding.proof,
              base: check.base,
              basis: check.treatment,
              in_scope: check.in_scope,
            };
      if (!source || !consistentRecheck(source, recheck))
        throw Error("Inconsistent recheck " + key);
      rechecks.push(recheck);
    }
    if (assessment.priority === "optional") {
      if (
        (check.current?.verdict !== "passes" ||
          isDeepStrictEqual(finding.proof, first.cases[index].finding.proof)) &&
        reportersOf(record).some((s) =>
          items(objectOf(record[s])!, "previous").some(
            (v) => v.key === key && v.state === "open",
          ),
        )
      )
        throw Error("Unresolved reviewer judgment " + key);
      continue;
    }
    const target = targetOf(key, side, finding, check, assessment);
    if (assessment.priority === "pending") pending.push(target);
    else if (
      (origin === "required" && !first.cases[index].needs_correction) ||
      (origin === "watch" && previouslyRequired.has(key))
    ) {
      const reopened =
        recheck?.state === "open"
          ? [{ side: "launch", reason: recheck.reason }]
          : reportersOf(record).flatMap((s) =>
              items(objectOf(record[s])!, "previous")
                .filter((v) => v.key === key && v.state === "open")
                .map((v) => ({ side: s, reason: v.reason })),
            );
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
