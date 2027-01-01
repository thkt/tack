import type { Stage } from "./evidence.ts";
import { checkRecordProblem } from "../check.ts";
import { decisionTarget, pendingProblem } from "./decisions.ts";
import { decisionProblem } from "./records.ts";
import {
  items,
  reviewHistory,
  type EffectiveReview,
  needsReview,
  agreementPeriod,
  resolveReview,
  effective,
  findingAction,
} from "./findings.ts";
import { type Problem, guide } from "../launch/recovery.ts";
import { finishedSessionOf, listOf, lastOf } from "../launch/state.ts";
import { nonEmpty, objectOf } from "../../../_lib/repository.ts";
interface Stop extends Problem {
  kind: "stop";
}

export const repairAnswering = (
  stored: Record<string, unknown>,
  reviewRound: unknown,
): Record<string, unknown> | null => {
  const last = lastOf(stored, "repairs");
  return last !== null && last.review_round === reviewRound ? last : null;
};

export interface CurrentReview
  extends Record<string, unknown>, EffectiveReview {}

function reviewSnapshot(stored: Record<string, unknown>) {
  const history = reviewHistory(stored);
  const last = objectOf(history.at(-1));
  const latest =
    last && Array.isArray(last.required) ? resolveReview(last) : null;
  const current: CurrentReview | null = latest
    ? { ...latest.record, ...latest.active }
    : null;
  return { history, latest, current };
}

export const currentReviewOf = (stored: Record<string, unknown>) =>
  reviewSnapshot(stored).current;

export const separateReviewer = (
  id: unknown,
  implemented: unknown,
  self?: unknown,
) => nonEmpty(id) && id !== implemented && id !== self;

export function reviewStatus(stored: Record<string, unknown>, issue: string) {
  const snapshot = reviewSnapshot(stored);
  const { current } = snapshot;
  const repairing = !!repairAnswering(stored, current?.round);
  const sameIssue = current?.issue_digest === issue;
  return {
    ...snapshot,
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
  const status = reviewStatus(stored, issue);
  const { current, repairing, sameIssue, pending } = status;
  if (!current) return { kind: "review" } as const;
  const changed = tree !== null && tree !== current.tree;
  const action = findingAction(current);
  if (pending.length && (changed || repairing || action !== "repair")) {
    return {
      kind: changed || repairing || action === "recheck" ? "refresh" : "stop",
      pending: pendingProblem(pending, current)!,
      repairing,
    } as const;
  }
  if (
    tree === null ||
    changed ||
    !sameIssue ||
    repairing ||
    current.agreement_generation !== stored.agreement_generation
  )
    return { kind: "review" } as const;
  if (action === "repair") return { kind: "repair", status } as const;
  if (action === "recheck" || needsReview(current))
    return { kind: "review" } as const;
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

const clarify = guide("ask", "requirements-clarification");

function repairProgress(
  stored: Record<string, unknown>,
  prior: Record<string, unknown>[],
) {
  const attempts = new Map<unknown, { count: number; latest: boolean }>();
  const repairsByRound = new Map<unknown, Set<unknown>>();
  for (const repair of items(stored, "repairs")) {
    const sent = repairsByRound.getOrInsertComputed(
      repair.review_round,
      () => new Set<unknown>(),
    );
    for (const key of listOf(repair, "targets")) sent.add(key);
  }
  const last = prior.at(-1);
  for (const record of prior) {
    const sent = repairsByRound.get(record.round);
    if (!sent && !attempts.size) continue;
    const active = effective(record);
    const unresolved = new Set(
      [...active.required, ...active.pending].map((item) => item.key),
    );
    for (const key of attempts.keys())
      if (!unresolved.has(key)) attempts.delete(key);
    if (!sent) continue;
    for (const { key } of active.repairable.filter((item) =>
      sent.has(item.key),
    )) {
      attempts.set(key, {
        count: (attempts.get(key)?.count ?? 0) + 1,
        latest: record === last,
      });
    }
  }
  return attempts;
}

export const convergenceStop = (
  stored: Record<string, unknown>,
  { history, latest } = reviewSnapshot(stored),
): Stop | null => {
  if (!latest?.active.repairable.length || !listOf(stored, "repairs").length)
    return null;
  const period = agreementPeriod(history, latest.record.issue_digest);
  const before = period.at(-2);
  const attempts = repairProgress(stored, period.slice(0, -1));
  const candidates = latest.active.repairable;
  const unchanged =
    before && repairAnswering(stored, before.round)?.changed === false;
  const kept = candidates
    .filter((item) => attempts.get(item.key)?.latest && reopenedAgain(item))
    .map((item) => String(item.key));
  if (unchanged && kept.length) {
    const detail = `The repair after review round ${String(before.round)} changed nothing, and the next review kept ${kept.join(", ")} open.`;
    return { kind: "stop", reason: "disagreement", next: clarify, detail };
  }
  if (history.length < 3) return null;
  const stuck = candidates.filter(
    (item) => (attempts.get(item.key)?.count ?? 0) >= 2,
  );
  if (stuck.length > 0) {
    const detail =
      stuck.map((item) => item.key).join(", ") +
      " remained unresolved after two repair rounds.";
    return { kind: "stop", reason: "not-converging", next: clarify, detail };
  }
  return null;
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
  return reviewProblem(worktree, stored) ?? checkRecordProblem(stored);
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
  const boundaries = new Set(
    listOf(stored, "agreement_changes").map(
      (change) => objectOf(change)?.after,
    ),
  );
  const findings = new Map<
    string,
    {
      key: string;
      kind: string;
      locations: unknown;
      problem: unknown;
      observations: unknown[];
    }
  >();
  const outside = new Map<string, Record<string, unknown>>();

  for (const [index, value] of reviews.entries()) {
    const record = objectOf(value) ?? {};
    const round = index + 1;
    const gap = (field: string, key?: string) =>
      gaps.push({ round, field, key });
    if (record.round !== round) gap("round");
    if (!nonEmpty(record.tree)) gap("tree");
    if (!Array.isArray(record.required)) gap("required");
    if (
      index &&
      (boundaries.has(index) ||
        objectOf(reviews[index - 1])?.issue_digest !== record.issue_digest)
    ) {
      for (const [key, entry] of findings)
        if (entry.kind === "pending") findings.delete(key);
    }
    if (record.panel === undefined && record.panel_seal === undefined) {
      if (!nonEmpty(record.empty_seal)) gap("panel");
      continue;
    }
    const active =
      index === reviews.length - 1 && current ? current : effective(record);
    const next = new Set<string>();
    for (const { key } of active.required) {
      if (!nonEmpty(key)) gap("required");
      else if (next.has(key)) gap("required", key);
      else next.add(key);
    }
    const pending = new Set(active.pending.map((item) => item.key));
    const kindOf = (key: string) =>
      next.has(key) ? "required" : pending.has(key) ? "pending" : undefined;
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
        (report) => !nonEmpty(report?.key) || !report.finding || !report.check,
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
  const { required, pending } = current;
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
