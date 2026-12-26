import type { Stage } from "./evidence.ts";
import { citedTextOf } from "../../_lib/issue.ts";
import { checkRecordProblem } from "./check.ts";
import {
  decisionTarget,
  reviewHistory,
  type EffectiveReview,
  needsReview,
  pendingProblem,
  reviewRoute,
  agreementPeriod,
  groupOf,
  decisionProblem,
  effective,
  findingKey,
} from "./decisions.ts";
import {
  type Problem,
  finishedSessionOf,
  nonEmpty,
  SIDES,
  guide,
  recoverWith,
  listOf,
  lastOf,
  objectOf,
} from "./launch-state.ts";
interface Stop extends Problem {
  kind: "stop";
}
type Verdict = "accepted" | "rejected";
const verdictOf = (rejected: boolean): Verdict =>
  rejected ? "rejected" : "accepted";

export const repairAnswering = (
  stored: Record<string, unknown>,
  reviewRound: unknown,
): Record<string, unknown> | null => {
  const last = lastOf(stored, "repairs");
  return last !== null && last.review_round === reviewRound ? last : null;
};

interface CurrentReview extends Record<string, unknown>, EffectiveReview {}

const latestReview = (history: unknown[]): CurrentReview | null => {
  const last = objectOf(history.at(-1));
  return last !== null && Array.isArray(last.required)
    ? { ...last, ...effective(last) }
    : null;
};

export const currentReviewOf = (stored: Record<string, unknown>) =>
  latestReview(reviewHistory(stored));

export const separateReviewer = (
  id: unknown,
  implemented: unknown,
  self: unknown,
) => nonEmpty(id) && id !== implemented && id !== self;

export function reviewStatus(stored: Record<string, unknown>, issue: string) {
  const history = reviewHistory(stored);
  const current = latestReview(history);
  const repairing = !!repairAnswering(stored, current?.round);
  const sameIssue = current?.issue_digest === issue;
  return {
    history,
    current,
    repairing,
    sameIssue,
    pending: sameIssue ? current.pending : [],
  };
}

export function reviewPlan(
  stored: Record<string, unknown>,
  issue: string,
  tree: string | null,
) {
  const { current, repairing, sameIssue, pending } = reviewStatus(
    stored,
    issue,
  );
  const changed = tree !== null && tree !== current?.tree;
  const fresh =
    current &&
    tree !== null &&
    !changed &&
    sameIssue &&
    current.agreement_generation === stored.agreement_generation &&
    !repairing;
  const route = reviewRoute(
    needsReview(current),
    pending.length > 0,
    !!current?.repairable.length,
    changed ||
      repairing ||
      (!!current?.unverified.length && !current.repairable.length),
  );
  if (route === "stop" || route === "refresh")
    return {
      kind: route,
      pending: pendingProblem(pending)!,
      repairing,
    } as const;
  if (!fresh || route === "review") return { kind: "review" } as const;
  if (route === "repair") return { kind: "repair", current } as const;
  const independentId = objectOf(current.independent)?.session_id;
  if (
    independentId !== undefined &&
    !separateReviewer(
      independentId,
      finishedSessionOf(stored),
      objectOf(current.self)?.session_id,
    )
  )
    return { kind: "review" } as const;
  return { kind: "accept", current, tree } as const;
}

const reopenedAgain = (entry: unknown): boolean => {
  return listOf(objectOf(entry) ?? {}, "reopened").length > 0;
};

type Counterexample = {
  line: string;
  key: string;
  base: "fails" | "unrunnable";
};

const counterexamplesOf = (
  required: Record<string, unknown>[],
  waived: Set<unknown>,
) => {
  const found: Counterexample[] = [];
  for (const entry of required) {
    if (waived.has(entry.key) || entry.basis !== "quoted") continue;
    if (typeof entry.quote !== "string" || entry.quote.trim() === "") continue;
    if (objectOf(entry.proof)?.kind !== "test") continue;
    const base = objectOf(entry.base)?.verdict;
    if (base !== "fails" && base !== "unrunnable") continue;
    if (objectOf(entry.current)?.verdict !== "fails") continue;
    found.push({
      line: citedTextOf(entry.quote),
      key: String(entry.key),
      base,
    });
  }
  return found;
};

export const effectivePeriod = (history: unknown[], issue: unknown) =>
  agreementPeriod(history, issue).map((record) => ({
    record,
    active: effective(record),
  }));

type Period = ReturnType<typeof effectivePeriod>;

const settlingStop = (worktree: string, period: Period): Stop | null => {
  const digest = period.at(-1)?.record.issue_digest;
  if (typeof digest !== "string" || digest === "") return null;
  const waived = new Set(
    period.values().flatMap(({ active }) => active.waived.keys()),
  );
  const origins = new Map<string, string>();
  const eligible = new Map<string, Counterexample>();
  const identities = new Map<string, string>();
  const priorGroups = new Set<string>();
  const groups = new Map<string, Map<string, string>>();
  for (const [index, { record, active }] of period.entries()) {
    if (index === period.length - 1) {
      for (const hit of representatives())
        priorGroups.add(
          JSON.stringify([hit.base, hit.line, origins.get(hit.key)]),
        );
    }
    const identity = groupOf(record);
    for (const side of SIDES) {
      const review = objectOf(record[side]) ?? {};
      listOf(review, "treatments").forEach((value, i) => {
        const check = objectOf(value);
        if (objectOf(check?.current)?.verdict === "fails")
          origins.getOrInsert(
            findingKey(Number(record.round), side, i),
            String(record.round),
          );
      });
    }
    for (const item of [...active.required, ...active.pending]) {
      const key = String(item.key);
      identities.set(key, String(identity(key)));
      if (!reopenedAgain(item)) origins.getOrInsert(key, String(record.round));
    }
    for (const hit of counterexamplesOf(active.repairable, waived)) {
      if (!origins.has(hit.key) || eligible.has(hit.key)) continue;
      eligible.set(hit.key, hit);
    }
  }
  function representatives() {
    const firstByGroup = new Map<string, Counterexample>();
    for (const hit of eligible.values()) {
      const id = identities.get(hit.key)!;
      const earlier = firstByGroup.get(id);
      if (
        !earlier ||
        Number(origins.get(hit.key)) < Number(origins.get(earlier.key))
      )
        firstByGroup.set(id, hit);
    }
    return firstByGroup.values();
  }
  const latest = new Map<string, Counterexample>();
  for (const hit of representatives()) {
    if (
      !priorGroups.has(
        JSON.stringify([hit.base, hit.line, origins.get(hit.key)]),
      )
    )
      latest.set(hit.base + ":" + hit.line, hit);
    groups
      .getOrInsertComputed(
        hit.base + ":" + hit.line,
        () => new Map<string, string>(),
      )
      .getOrInsert(origins.get(hit.key)!, hit.key);
  }
  for (const [key, { line, base }] of latest) {
    const hits = [...groups.get(key)!]
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([round, key]) => `round ${round} (${key})`);
    if (hits.length >= 3) {
      const outcome =
        base === "fails" ? "fails" : "fails on the current tree but cannot run";
      const detail = `${hits.length} review rounds reported a new required finding that quotes the specification line ${JSON.stringify(line)} with a test proof that ${outcome} on the base commit: ${hits.join(", ")}.`;
      const condition = "repeated-finding";
      const next =
        base === "fails"
          ? guide("ask", condition)
          : recoverWith(worktree, "repair", "approved-repair");
      return { kind: "stop", reason: "not-settling", detail, next };
    }
  }
  return null;
};

const clarify = guide("ask", "requirements-clarification");

function repairProgress(stored: Record<string, unknown>, prior: Period) {
  const attempts = new Map<unknown, { count: number; latest: boolean }>();
  const repairs = listOf(stored, "repairs");
  if (!prior.length || !repairs.length) return attempts;
  const repairsByRound = Map.groupBy(
    repairs.map(objectOf),
    (repair) => repair?.review_round,
  );
  const last = prior.at(-1)?.record;
  for (const { record, active } of prior) {
    const sent = repairsByRound.get(record.round);
    if (!sent && !attempts.size) continue;
    const unresolved = new Set(
      [...active.required, ...active.pending].map((item) => item.key),
    );
    for (const key of attempts.keys())
      if (!unresolved.has(key)) attempts.delete(key);
    if (!sent) continue;
    for (const { key } of active.repairable) {
      if (
        !sent.some(
          (repair) =>
            repair &&
            (repair.targets === undefined ||
              listOf(repair, "targets").includes(key)),
        )
      )
        continue;
      attempts.set(key, {
        count: (attempts.get(key)?.count ?? 0) + 1,
        latest: record === last,
      });
    }
  }
  return attempts;
}

export const convergenceStop = (
  worktree: string,
  stored: Record<string, unknown>,
  current: { required: unknown[] },
): Stop | null => {
  const reviews = reviewHistory(stored);
  const period = effectivePeriod(
    reviews,
    objectOf(reviews.at(-1))?.issue_digest,
  );
  const before = period.at(-2)?.record;
  const attempts = repairProgress(stored, period.slice(0, -1));
  const candidates =
    period.at(-1)?.active.repairable ??
    current.required.map((value) => objectOf(value) ?? {});
  const unchanged =
    before && repairAnswering(stored, before.round)?.changed === false;
  const kept = candidates
    .filter((item) => attempts.get(item.key)?.latest && reopenedAgain(item))
    .map((item) => String(item.key));
  if (unchanged && kept.length) {
    const detail = `The repair after review round ${String(before.round)} changed nothing, and the next review kept ${kept.join(", ")} open.`;
    return { kind: "stop", reason: "disagreement", next: clarify, detail };
  }
  if (reviews.length < 3) return null;
  const stuck = candidates.filter(
    (item) => (attempts.get(item.key)?.count ?? 0) >= 2,
  );
  if (stuck.length > 0) {
    const detail =
      stuck.map((item) => item.key).join(", ") +
      " remained unresolved after two repair rounds.";
    return { kind: "stop", reason: "not-converging", next: clarify, detail };
  }
  return settlingStop(worktree, period);
};

export const reviewOrderProblem = ({
  reviews,
}: Record<string, unknown>): Problem | null => {
  if (reviews === undefined) return null;
  if (
    Array.isArray(reviews) &&
    reviews.every((record, index) => objectOf(record)?.round === index + 1)
  )
    return null;
  return {
    reason: "review-inconsistent",
    detail:
      "Review rounds must be numbered consecutively from 1. Inspect launch.json before resuming.",
  };
};

export const reviewProblem = (
  worktree: string,
  stored: Record<string, unknown>,
) => reviewOrderProblem(stored) ?? decisionProblem(worktree, stored);

export const recordProblem = (
  worktree: string,
  stored: Record<string, unknown>,
): Problem | null => {
  const problem = reviewProblem(worktree, stored);
  if (problem) return problem;
  const current = lastOf(stored, "reviews");
  if (current && !Array.isArray(current.required))
    return {
      reason: "review-inconsistent",
      detail: "The last review lacks a required array.",
    };
  if (
    current &&
    !current.evidence &&
    Array.isArray(current.required) &&
    Object.hasOwn(current, "verdict") &&
    current.verdict !== verdictOf(current.required.length > 0)
  ) {
    const detail =
      current.verdict === "accepted" || current.verdict === "rejected"
        ? `The last review says ${current.verdict} but records ${current.required.length} required findings. Inspect launch.json before resuming.`
        : "The last review verdict must be accepted or rejected. Inspect launch.json before resuming.";
    return { reason: "review-inconsistent", detail };
  }
  return checkRecordProblem(stored);
};

interface ReviewGap {
  round: number;
  field: string;
  key?: string;
}
interface ReviewSummary {
  unresolved: Record<string, unknown>[] | null;
  review_gaps: ReviewGap[];
}

export const unresolvedOf = (
  stored: Record<string, unknown>,
  current: ReturnType<typeof currentReviewOf>,
): ReviewSummary | Problem => {
  const reviews = listOf(stored, "reviews");
  const gaps: ReviewGap[] = [];
  const findings = new Map<
    string,
    {
      key: string;
      kind: string;
      location: unknown;
      problem: unknown;
      observations: unknown[];
    }
  >();
  const outside = new Map<string, Record<string, unknown>>();
  let required: Iterable<string> = [];

  for (const [index, value] of reviews.entries()) {
    const record = objectOf(value) ?? {};
    const round = index + 1;
    const gap = (field: string, key?: string) =>
      gaps.push({ round, field, key });
    if (record.round !== round) gap("round");
    if (!nonEmpty(record.tree)) gap("tree");
    if (!Array.isArray(record.required)) gap("required");
    const byKey = (field: string, entries: unknown[]) => {
      const map = new Map<string, Record<string, unknown> | null>();
      for (const entry of entries) {
        const item = objectOf(entry);
        if (!nonEmpty(item?.key)) {
          gap(field);
          continue;
        }
        const duplicate = map.has(item.key);
        if (duplicate) gap(field, item.key);
        map.set(item.key, duplicate ? null : item);
      }
      return map;
    };
    const active =
      index === reviews.length - 1 && current ? current : effective(record);
    if (
      index &&
      objectOf(reviewHistory(stored, index).at(-1))?.issue_digest !==
        record.issue_digest
    ) {
      for (const [key, entry] of findings)
        if (entry.kind === "pending") findings.delete(key);
    }
    const next = byKey("required", active.required);
    const pending = new Set(active.pending.map((item) => item.key));
    const kindOf = (key: string) =>
      next.has(key) ? "required" : pending.has(key) ? "pending" : undefined;
    if (record.panel !== undefined || record.panel_seal !== undefined) {
      const panel = objectOf(record.panel) ?? {};
      const stages = listOf(panel, "stages");
      const monitored = listOf(panel, "monitored");
      const reports =
        (stages.at(-1) as Stage | undefined)?.cases ??
        (monitored.length ? [] : undefined);
      if (
        !Array.isArray(reports) ||
        (!reports.length && !monitored.length) ||
        reports.some(
          (report) =>
            !nonEmpty(report?.key) || !report.finding || !report.check,
        )
      ) {
        return {
          reason: "review-inconsistent",
          detail: "Missing assessment cases in review round " + round,
        };
      }
      for (const { key, finding, check, recheck } of reports) {
        if (active.waived.has(key)) {
          findings.delete(key);
          outside.delete(key);
          continue;
        }
        const kind = kindOf(key) ?? check.treatment;
        const observations = [
          ...(findings.get(key)?.observations ?? []),
          { round, tree: record.tree, treatment: check },
        ];
        const entry = { ...finding, key, kind, observations };
        if (
          kind === "required" ||
          kind === "pending" ||
          key.startsWith(round + "-")
        )
          findings.set(key, entry);
        else findings.delete(key);
        const outsideMatches = recheck?.out_of_scope ?? check.out_of_scope;
        if (outsideMatches?.length)
          outside.set(key, {
            ...entry,
            kind: "out-of-scope",
            round,
            matches: outsideMatches,
          });
        else outside.delete(key);
      }
      required = next.keys();
      continue;
    }
    for (const value of listOf(record, "refreshed")) {
      const refreshed = objectOf(value);
      const key = String(refreshed?.key);
      const item = findings.get(key);
      if (!item) continue;
      const kind = kindOf(key);
      if (active.waived.has(key) || !kind) {
        findings.delete(key);
        outside.delete(key);
      } else {
        item.kind = kind;
        item.observations.push({
          round,
          tree: record.tree,
          treatment: refreshed?.check,
        });
      }
    }
    const rechecks = byKey("rechecks", listOf(record, "rechecks"));
    const previous = SIDES.map((side) => {
      const field = `${side}.previous`;
      return {
        field,
        votes: byKey(field, listOf(objectOf(record[side]) ?? {}, "previous")),
      };
    });
    for (const key of required) {
      if (active.waived.has(key)) {
        findings.delete(key);
        outside.delete(key);
        continue;
      }
      const item = findings.get(key);
      if (!item) continue;
      const check = rechecks.get(key);
      item.observations.push({
        round,
        tree: record.tree,
        recheck: check ?? null,
        self: previous[0].votes.get(key) ?? null,
        independent: previous[1].votes.get(key) ?? null,
      });
      if (Array.isArray(check?.out_of_scope)) {
        if (check.out_of_scope.length)
          outside.set(key, {
            ...item,
            kind: "out-of-scope",
            round,
            matches: check.out_of_scope,
          });
        else outside.delete(key);
      }
      if (next.has(key)) continue;
      let closed = check?.state === "fixed";
      if (check === undefined || check?.state === "unrunnable") {
        closed = true;
        for (const { field, votes } of previous) {
          const vote = votes.get(key);
          if (vote?.state === "fixed" || vote?.state === "withdrawn") continue;
          closed = false;
          if (vote !== null) gap(field, key);
        }
      } else if (check && !closed) gap("rechecks", key);
      if (closed) findings.delete(key);
      else item.kind = "unconfirmed";
    }

    for (const side of SIDES) {
      const review = objectOf(record[side]) ?? {};
      const reported = listOf(review, "findings");
      const treatments = listOf(review, "treatments");
      if (!Array.isArray(review.findings)) gap(`${side}.findings`);
      if (treatments.length > reported.length) gap(`${side}.treatments`);
      for (const [position, entry] of reported.entries()) {
        const finding = objectOf(entry);
        const treated = objectOf(treatments[position]);
        const key = findingKey(round, side, position);
        if (active.waived.has(key)) continue;
        const treatment = treated?.treatment;
        const known = finding && nonEmpty(treatment);
        if (!known) gap(`${side}.${finding ? "treatments" : "findings"}`, key);
        const kind = kindOf(key) ?? (known ? treatment : "unconfirmed");
        const item = {
          key,
          kind,
          location: finding?.location,
          problem: finding?.problem,
          condition: finding?.condition,
          proof: finding?.proof,
          observations: [{ round, tree: record.tree, treatment: treated }],
        };
        findings.set(key, item);
        const matches = treated?.out_of_scope ?? next.get(key)?.out_of_scope;
        if (Array.isArray(matches) && matches.length)
          outside.set(key, { ...item, kind: "out-of-scope", round, matches });
      }
    }
    for (const [key, entry] of next) {
      if (findings.has(key)) continue;
      gap("findings", key);
      findings.set(key, {
        key,
        kind: "required",
        location: entry?.location,
        problem: entry?.problem,
        observations: [],
      });
    }
    required = next.keys();
  }
  return {
    unresolved: reviews.length
      ? [...findings.values(), ...outside.values()]
      : null,
    review_gaps: gaps,
  };
};

export const decisionFields = (
  worktree: string,
  stored: Record<string, unknown>,
  current: ReturnType<typeof currentReviewOf>,
) => {
  const last = lastOf(stored, "reviews");
  if (!last || !current || current.issue_digest !== stored.issue_digest)
    return {};
  if (repairAnswering(stored, last.round)) return {};
  const disputed = objectOf(objectOf(stored.trial)?.pending);
  const { required, pending } = disputed
    ? { required: [], pending: [disputed] }
    : current;
  return required.length || pending.length
    ? {
        pending,
        decision_args: [
          "resume",
          worktree,
          "--decide",
          decisionTarget(worktree, stored, last),
        ],
      }
    : {};
};
