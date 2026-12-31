import { project, reportersOf } from "./verdict.ts";
import { validDecisions, reviewScope } from "./decisions.ts";
import {
  items,
  effective,
  type Panel,
  reviewHistory,
  tracked,
} from "./findings.ts";
import { isDeepStrictEqual } from "node:util";
import {
  listOf,
  confirmation as digest,
  reviewFields,
  projectedReviews,
  preparedAt,
} from "../launch/state.ts";
import { type Problem } from "../launch/recovery.ts";
import { nonEmpty, objectOf } from "../../../_lib/repository.ts";

type Item = Record<string, unknown>;
export const decisionHistory = (previous: unknown, review: Item) => {
  const last = objectOf(previous);
  const { decision_history: _, decisions: _decisions, ...original } = review;
  return last?.decisions || last?.decision_history
    ? { decision_history: digest(last, original) }
    : {};
};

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
    if (!valid || !validDecisions(worktree, stored, record)) return bad;
  }
  return null;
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
  digest(reviewScope(worktree, stored, record), stored.base, record);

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
