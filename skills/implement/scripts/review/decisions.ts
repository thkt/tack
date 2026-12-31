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
  type Vote,
  type Assessment,
  checkVotes,
  verdictChange,
  requiredJudgment,
  openQuestion,
  consensus,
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
function firstByKey<T extends { key?: unknown }>(entries: T[]) {
  const byKey = new Map<unknown, T>();
  for (const entry of entries) byKey.getOrInsert(entry.key, entry);
  return byKey;
}
const items = (record: Item, name: string) =>
  listOf(record, name).map((item) => objectOf(item) ?? {});
export const findingKey = (round: number, side: Side, index: number) =>
  `${round}-${side}-${index + 1}`;
const digest = (...values: unknown[]) => sha256(JSON.stringify(values));

const assessmentsOf = (record: Item) => items(record, "evidence");

export function relationsOf(record: Item, assessments = assessmentsOf(record)) {
  const links = new Map<
    unknown,
    { identity: unknown; depends_on: string[]; possible_duplicates: unknown[] }
  >();
  for (const entry of Iterator.concat(
    items(record, "dependency_links"),
    assessments,
  )) {
    links.set(entry.key, {
      identity: entry.identity || entry.key,
      depends_on: listOf(entry, "depends_on").map(String),
      possible_duplicates: listOf(entry, "possible_duplicates"),
    });
  }
  const panel = objectOf(record.panel) ?? {};
  const silent = new Set<unknown>();
  for (const report of items(panel, "monitored")) {
    silent.add(report.key);
    links.set(report.key, {
      identity: objectOf(report.prior_duplicate)?.key ?? report.key,
      depends_on: listOf(report, "prior_dependencies").map(String),
      possible_duplicates: [],
    });
  }
  const stage = items(panel, "stages").at(-1);
  if (stage) {
    const votes = objectOf(stage.votes) ?? {};
    items(stage, "cases").forEach((report, i) => {
      const link = links.get(report.key);
      if (!link) return;
      const pair = SIDES.map((side) => objectOf(listOf(votes, side)[i]) ?? {});
      link.depends_on = [
        ...new Set(
          [
            ...listOf(report, "prior_dependencies"),
            ...pair.flatMap((vote) => listOf(vote, "depends_on")),
          ].map(String),
        ),
      ];
      const leader = objectOf(report.prior_duplicate)?.key;
      if (
        leader &&
        silent.has(leader) &&
        !pair.every((vote) => vote.separation)
      )
        link.identity = leader;
    });
  }
  const group = (key: unknown) => {
    for (let i = 0; i < links.size; i++) {
      const next = links.get(key)?.identity;
      if (!next || next === key) break;
      key = next;
    }
    return key;
  };
  return { links, group };
}

type Group = ReturnType<typeof relationsOf>["group"];

function sharesDecision(assessments: Item[], group: Group) {
  const votes = new Map(
    assessments.map((item) => [
      item.key,
      items(item, "confirmed") as unknown as Vote[],
    ]),
  );
  return (key: unknown, other: unknown, judgment: "require" | "waive") => {
    if (key === other) return true;
    if (group(key) !== group(other)) return false;
    const a = votes.get(key) ?? [];
    const b = votes.get(other) ?? [];
    if (!a.length || !b.length) return true;
    if (a.length !== SIDES.length || b.length !== SIDES.length) return false;
    const pair = [...a, ...b];
    if (
      !pair.every(
        (v) =>
          typeof v.expected === "string" &&
          v.expected.trim() === a[0].expected.trim(),
      )
    )
      return false;
    return (
      pair.every(
        (v) => typeof v.quote === "string" && v.quote === a[0].quote,
      ) ||
      (judgment === "require" &&
        pair.every((v) => requiredJudgment(v.judgment)))
    );
  };
}

export interface EffectiveReview {
  required: Item[];
  unverified: Item[];
  repairable: Item[];
  pending: Item[];
  waived: Map<unknown, Item>;
}

function humanDecisions(
  record: Item,
  assessments = assessmentsOf(record),
  group?: Group,
) {
  const pending = items(record, "pending");
  const waived = new Map(
    assessments
      .filter((item) => item.inherited)
      .map((item) => [item.key, item]),
  );
  const confirmed: { target: Item; decision: Item }[] = [];
  const decisions = items(record, "decisions");
  const result = { waived, confirmed, pending, assessments, decisions };
  if (!decisions.length) return result;
  const shares = sharesDecision(
    assessments,
    group ?? relationsOf(record, assessments).group,
  );
  for (const decision of decisions) {
    const { key, judgment } = decision;
    if (judgment === "require") {
      const targets = pending.filter((target) =>
        shares(key, target.key, judgment),
      );
      confirmed.push(...targets.map((target) => ({ target, decision })));
      continue;
    }
    if (judgment !== "waive") continue;
    waived.set(key, decision);
    const matches = assessments.filter((item) =>
      shares(key, item.key, judgment),
    );
    for (const item of matches) waived.set(item.key, decision);
  }
  return result;
}

const lacksProof = (entry: Item) =>
  entry.unverified ||
  items(entry, "confirmed").some((vote) => vote.judgment === "invalid-proof");

export function resolveReview(record: Item) {
  const assessments = assessmentsOf(record);
  const { links, group } = relationsOf(record, assessments);
  const { waived, confirmed, pending, decisions } = humanDecisions(
    record,
    assessments,
    group,
  );
  const required = [
    ...items(record, "required"),
    ...confirmed.map(({ target }) => target),
  ];
  const waiting = pending.filter(
    (item) => !waived.has(item.key) && !required.includes(item),
  );
  const passed = (item: Item) => objectOf(item.current)?.verdict === "passes";
  const selected = new Set(
    decisions
      .values()
      .filter((d) => d.judgment === "require")
      .map((d) => d.key),
  );
  const open = required.filter(
    (item) =>
      !waived.has(item.key) && (!passed(item) || selected.has(item.key)),
  );
  const remaining = assessments.filter((entry) => !waived.has(entry.key));
  const invalid = new Set(
    remaining.filter(lacksProof).map((entry) => group(entry.key)),
  );
  const unverified = open.filter(
    (item) => passed(item) || invalid.has(group(item.key)),
  );
  const blocked = new Set(
    [...waiting, ...unverified].map((item) => group(item.key)),
  );
  const excluded = new Set(waived.keys().map(group));
  const openKeys = new Set(open.map((item) => item.key));
  for (let size = -1; size !== blocked.size;) {
    size = blocked.size;
    for (const [key, link] of links) {
      if (excluded.has(group(key)) && !openKeys.has(key)) continue;
      if (
        [...link.depends_on, ...link.possible_duplicates].some((k) =>
          blocked.has(group(k)),
        )
      )
        blocked.add(group(key));
    }
  }
  const active: EffectiveReview = {
    required: open,
    unverified,
    repairable: open.filter((item) => !blocked.has(group(item.key))),
    pending: waiting,
    waived,
  };
  return { record, active, links, group, assessments };
}

export const effective = (record: Item) => resolveReview(record).active;

export const needsReview = (record: Item | null) =>
  record !== null &&
  (record.verdict === "rejected" ||
    items(record, "decisions").some((item) => item.judgment === "waive"));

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
    items(assessment, "confirmed").some((v) => v.judgment === "regression");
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

export function previousMatches(previous: Item[], keys: readonly unknown[]) {
  const remaining = new Set(keys);
  return (
    previous.every(
      (vote) => remaining.delete(vote.key) && STATES.includes(vote.state),
    ) && remaining.size === 0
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

function hasReviews(
  record: Item,
): record is Item &
  Record<Side, Item & { findings: unknown[]; treatments: unknown[] }> {
  return SIDES.every((side) => {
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
  const evidence = firstByKey(assessmentsOf(record));
  const gaps = pending.map(({ key, problem, question }) => {
    const entry = evidence.get(key) ?? {};
    const votes = items(entry, "confirmed");
    return {
      key,
      problem,
      votes: votes.map(
        ({ judgment, expected, verification, question_answered }, i) => ({
          side: SIDES[i],
          judgment,
          expected,
          verification,
          question_answered,
        }),
      ),
      question: question || undefined,
      missing: entry.missing,
      possible_duplicates: entry.possible_duplicates,
      unverified: !!lacksProof(entry),
    };
  });
  return {
    reason: "review-pending",
    detail: gaps.map((gap) => JSON.stringify(gap)).join("\n"),
    next: gaps.some((gap) => !gap.unverified && gap.votes.some(openQuestion))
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
  const remaining =
    active.repairable.length || active.unverified.length
      ? null
      : pendingProblem(active.pending, updated);
  if (remaining) return { action: "decide", ok: true, ...remaining };
  return {
    action: "decide",
    ok: true,
    next: resumeWith(gate.root, "decision-recorded"),
  };
}

export interface Panel {
  version?: 2;
  context: string;
  lines: string[];
  scope: unknown;
  stages: Stage[];
  monitored?: Report[];
}

export function reviewHistory(stored: Item, limit?: number) {
  const reviews = listOf(stored, "reviews");
  const count = limit ?? reviews.length;
  if (!count) return [];
  let start = 0;
  for (const { after } of items(stored, "agreement_changes")) {
    if (typeof after === "number" && after <= count)
      start = Math.max(start, after);
  }
  if (start === count)
    return [{ ...objectOf(reviews[count - 1]), issue_digest: null }];
  return !start && count === reviews.length
    ? reviews
    : reviews.slice(start, count);
}

export function agreementPeriod(history: unknown[], issue: unknown): Item[] {
  return history.slice(
    history.findLastIndex((value) => objectOf(value)?.issue_digest !== issue) +
      1,
  ) as Item[];
}

export interface Confirmation {
  round: number;
  key: string;
  selected: string;
  reason: string;
  target: Item;
}

export function confirmationsOf(history: unknown[], issue: string) {
  return reviewReferences(history, issue, "repair").confirmations;
}

export function reviewReferences(
  history: unknown[],
  issue: string,
  mode: "review" | "repair" = "review",
) {
  const period = agreementPeriod(history, issue);
  const waivers: ReturnType<typeof waiverSources> = [];
  const confirmed: Confirmation[] = [];
  const waived = new Set<unknown>();
  for (const record of period) {
    const active = humanDecisions(record);
    if (mode === "review") waivers.push(...waiverSources(record, active));
    for (const key of active.waived.keys()) waived.add(key);
    for (const {
      decision: { key, reason },
      target,
    } of active.confirmed) {
      if (nonEmpty(key) && nonEmpty(reason))
        confirmed.push({
          round: Number(record.round),
          key: String(target.key),
          selected: key,
          reason,
          target,
        });
    }
  }
  return {
    period,
    waivers,
    confirmations: confirmed.filter((item) => !waived.has(item.key)),
  };
}

function waiverSources(
  record: Item,
  { decisions, pending, assessments }: ReturnType<typeof humanDecisions>,
) {
  const waivers = decisions.filter((d) => d.judgment === "waive");
  if (!waivers.length) return [];
  const targets = firstByKey([...items(record, "required"), ...pending]);
  const evidence = firstByKey(assessments);
  const rechecks = firstByKey(items(record, "rechecks"));
  return waivers.map(({ key, reason }) => {
    const target = targets.get(key);
    if (!target || !nonEmpty(key) || !nonEmpty(reason))
      throw Error("Invalid human waiver");
    return {
      round: Number(record.round),
      key,
      reason,
      tree: record.tree,
      target,
      verified: SIDES.map((side) => objectOf(record[side])?.verified),
      evidence: evidence.get(key),
      recheck: rechecks.get(key),
    };
  });
}

interface TrackedFinding {
  key: string;
  side: Side;
  finding: Finding;
  prior_duplicate?: Report["prior_duplicate"];
  prior_dependencies?: string[];
}
interface WatchedFinding extends TrackedFinding {
  origin: "watch";
  passed: boolean;
}
interface ActiveFinding extends TrackedFinding {
  origin: "required" | "pending";
  pending_corrections?: Report["pending_corrections"];
  pending_faults?: Report["pending_faults"];
  prior_candidates?: string[];
  needs_correction?: boolean;
}

export function tracked(
  last: Item | null,
  issue: string,
): (ActiveFinding | WatchedFinding)[] {
  if (!last) return [];
  return trackedFrom(resolveReview(last), issue);
}

export function trackedFrom(
  {
    record: last,
    active: previous,
    links,
    group,
    assessments: entriesOfLast,
  }: ReturnType<typeof resolveReview>,
  issue: string,
): (ActiveFinding | WatchedFinding)[] {
  const same = last.issue_digest === issue;
  const stage = (last.panel as Panel | undefined)?.stages.at(-1);
  const reports = firstByKey(stage?.cases ?? []);
  const assessments = firstByKey(entriesOfLast);
  const entries = [...previous.required, ...(same ? previous.pending : [])];
  const dependenciesOf = (key: unknown) =>
    same
      ? (links.get(key)?.depends_on ?? []).filter(
          (target) => target !== key && !previous.waived.has(target),
        )
      : [];
  const leaders = new Map<unknown, string>();
  const duplicateOf = (key: string) => {
    if (!same) return undefined;
    const leader = leaders.getOrInsert(group(key), key);
    return leader === key ? undefined : { key: leader };
  };
  const targets = entries.map((item, index) => {
    const prior_duplicate = duplicateOf(String(item.key));
    const prior_dependencies = dependenciesOf(item.key);
    const finding =
      reports.get(item.key)?.finding ?? (item as unknown as Finding);
    const origin =
      index < previous.required.length
        ? ("required" as const)
        : ("pending" as const);
    const evidence = assessments.get(item.key);
    const duplicates =
      same && evidence ? listOf(evidence, "possible_duplicates") : [];
    const groups = new Set(duplicates.map(group));
    const prior_candidates = groups.size
      ? entries
          .slice(0, index)
          .filter((other) => groups.has(group(other.key)))
          .map((other) => String(other.key))
      : [];
    const pending_corrections =
      evidence?.pending_corrections as Report["pending_corrections"];
    const pending_faults = evidence?.pending_faults as Report["pending_faults"];
    const needsCorrection =
      evidence &&
      (evidence.needs_correction ||
        (finding.proof.kind !== "none" &&
          items(evidence, "confirmed").some(
            (vote) => vote.judgment === "invalid-proof",
          )));
    return {
      key: String(item.key),
      side: item.side as Side,
      finding,
      origin,
      ...(pending_corrections ? { pending_corrections } : {}),
      ...(pending_faults ? { pending_faults } : {}),
      ...(prior_candidates.length ? { prior_candidates } : {}),
      ...(prior_duplicate ? { prior_duplicate } : {}),
      ...(prior_dependencies.length ? { prior_dependencies } : {}),
      ...(needsCorrection ? { needs_correction: true } : {}),
    };
  });
  if (!same) return targets;
  const panel = last.panel as Panel | undefined;
  const watches = new Map<string, WatchedFinding>();
  for (const { key, side, finding, check } of [
    ...(panel?.monitored ?? []),
    ...(stage?.cases ?? []),
  ]) {
    if (finding.proof.kind !== "none" && !previous.waived.has(key))
      watches.set(key, {
        key,
        side,
        finding,
        origin: "watch",
        passed: check.current?.verdict === "passes",
      });
  }
  for (const item of entries) watches.delete(String(item.key));
  return [
    ...targets,
    ...Array.from(watches.values(), (item) => {
      const prior_duplicate = duplicateOf(item.key);
      const prior_dependencies = dependenciesOf(item.key);
      return {
        ...item,
        ...(prior_duplicate ? { prior_duplicate } : {}),
        ...(prior_dependencies.length ? { prior_dependencies } : {}),
      };
    }),
  ];
}

function validEmptyReview(worktree: string, stored: Item, record: Item) {
  if (
    !hasReviews(record) ||
    record.verdict !== "accepted" ||
    !isDeepStrictEqual(record.required, []) ||
    !isDeepStrictEqual(record.rechecks, [])
  )
    return false;
  for (const side of SIDES) {
    const reply = objectOf(record[side]);
    if (
      !reply ||
      !Array.isArray(reply.previous) ||
      !previousMatches(items(reply, "previous"), []) ||
      record[side].findings.length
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
  const first = stages[0];
  const last = stages.at(-1)!;
  const verified = stages[1] ?? first;
  if (stages.length > 2 || (stages[1] && verified.phase !== "verification"))
    throw Error("Invalid verification stage");
  const unresolved = new Set<number>();
  const invalid = new Set<number>();
  let requested = false;
  if (verified.cases.length !== first.cases.length)
    throw Error("Incomplete verification");
  for (const [i, original] of first.cases.entries()) {
    const revision = revisionOf(first, i);
    const { correction, fault } = revision;
    if (revision.unresolved) unresolved.add(i);

    const changed =
      correction && !isDeepStrictEqual(correction, original.finding.proof);
    if (original.needs_correction && !changed) invalid.add(i);
    if (correction || fault) requested = true;
    const actual = verified.cases[i];

    if (verified !== first) checkMeasurements(actual);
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
  if (requested !== (verified !== first))
    throw Error("Incorrect verification phase");
  const unexecuted = stages.flatMap((stage) =>
    checkVotes(
      stage,
      context,
      lines,
      waivers,
      confirmations,
      stage === first ? undefined : first,
    ),
  );
  for (const i of unresolved)
    for (const side of SIDES) unexecuted.push([i, first.votes[side][i]]);
  return consensus(
    last,
    unresolved,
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
      original && assessmentsOf(original).find((entry) => entry.key === key);
    if (!prior || prior.unverified || prior.priority !== "pending") continue;
    if (verdictChange(target, last.cases[index].check)) continue;
    const votes = items(prior, "confirmed");
    if (
      SIDES.every((side, i) => {
        const vote = last.votes[side][index];
        const previous = votes[i];
        return (
          vote.judgment === "human-decision" &&
          vote.question_answered === true &&
          previous &&
          (previous.judgment !== "invalid-proof" ||
            last.cases[index].finding.proof.kind === "none")
        );
      })
    )
      answered.add(key);
  }
  return answered;
}

function projectedReview(source: Item, stored: Item, index?: number) {
  const projection =
    source.panel === undefined
      ? { verdict: "accepted", required: [], rechecks: [] }
      : project(source.panel as Panel, reviewHistory(stored, index), source);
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
    ...SIDES.flatMap((side) => {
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
  for (const side of SIDES) {
    if (!previousMatches(items(objectOf(record[side])!, "previous"), judged))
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
  const expectedChecks = new Map(
    rerunByProof(
      prior?.active.required ?? [],
      previous?.issue_digest !== issue,
    ).map((item) => [item.key, item]),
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
    last.cases.some((item) => item.origin === "watch")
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
        SIDES.some((s) =>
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
          : SIDES.flatMap((s) =>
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
