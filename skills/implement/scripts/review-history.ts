import { candidates } from "./improvements.ts";
import { citedTextOf } from "../../_lib/issue.ts";
import { checkRecordProblem } from "./check.ts";
import {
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

export const currentReviewOf = (
  stored: Record<string, unknown>,
): CurrentReview | null => {
  const last = objectOf(reviewHistory(stored).at(-1));
  return last !== null && Array.isArray(last.required)
    ? { ...last, ...effective(last) }
    : null;
};

export const separateReviewer = (
  id: unknown,
  implemented: unknown,
  self: unknown,
) => nonEmpty(id) && id !== implemented && id !== self;

export function reviewStatus(stored: Record<string, unknown>, issue: string) {
  const current = currentReviewOf(stored);
  const repairing = !!repairAnswering(stored, current?.round);
  const sameIssue = current?.issue_digest === issue;
  return {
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
    !!fresh &&
      !pending.length &&
      !current.repairable.length &&
      candidates(stored, current).length > 0,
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
    const line = citedTextOf(entry.quote);
    found.push({ line, key: String(entry.key), base });
  }
  return found;
};

const settlingStop = (worktree: string, reviews: unknown[]): Stop | null => {
  const records = reviews.map(objectOf);
  const digest = records.at(-1)?.issue_digest;
  if (typeof digest !== "string" || digest === "") return null;
  const matching = agreementPeriod(records, digest);
  const waived = new Set(
    matching.flatMap((record) => [...effective(record).waived.keys()]),
  );
  const origins = new Map<string, string>();
  const eligible = new Map<string, Counterexample>();
  const identities = new Map<string, string>();
  const priorGroups = new Set<string>();
  const groups = new Map<string, Map<string, string>>();
  for (const record of matching) {
    if (record === matching.at(-1)) {
      for (const hit of representatives())
        priorGroups.add(
          JSON.stringify([hit.base, hit.line, origins.get(hit.key)]),
        );
    }
    const active = effective(record);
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

function repairProgress(
  stored: Record<string, unknown>,
  prior: Record<string, unknown>[],
) {
  const attempts = new Map<unknown, { count: number; latest: boolean }>();
  const repairs = listOf(stored, "repairs");
  if (!prior.length || !repairs.length) return attempts;
  const repairsByRound = Map.groupBy(
    repairs.map(objectOf),
    (repair) => repair?.review_round,
  );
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
  const period = agreementPeriod(
    reviews,
    objectOf(reviews.at(-1))?.issue_digest,
  );
  const before = period.at(-2);
  const attempts = repairProgress(stored, period.slice(0, -1));
  const candidates = period.length
    ? effective(period.at(-1)!).repairable
    : current.required.map((value) => objectOf(value) ?? {});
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
  return settlingStop(worktree, reviews);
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

export const recordProblem = (
  worktree: string,
  stored: Record<string, unknown>,
): Problem | null => {
  const problem =
    reviewOrderProblem(stored) ?? decisionProblem(worktree, stored);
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
