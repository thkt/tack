import {
  firstByKey,
  items,
  lacksProof,
  evaluationOf,
  findingAction,
  resolveReview,
  effective,
} from "./findings.ts";
import { openQuestion } from "./evidence.ts";
import { readJson, treeHash } from "../../../_lib/gate.ts";
import {
  lastOf,
  listOf,
  type Prepared,
  confirmation as digest,
  writeLaunch,
  launchStorage,
} from "../launch/state.ts";
import { agreedIssueOf } from "../launch/issue.ts";
import {
  guide,
  type Problem,
  type Result,
  resumeWith,
  stopped,
} from "../launch/recovery.ts";
import { nonEmpty } from "../../../_lib/repository.ts";

type Item = Record<string, unknown>;
export const reviewScope = (worktree: string, stored: Item, record: Item) => [
  worktree,
  stored.repository,
  stored.issue,
  record.issue_digest,
  record.round,
  record.tree,
];

export function decisionTarget(worktree: string, stored: Item, record: Item) {
  return digest(reviewScope(worktree, stored, record), record);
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

export function validDecisions(worktree: string, stored: Item, record: Item) {
  if (record.decisions === undefined) return true;
  if (!Array.isArray(record.decisions) || !record.decisions.length)
    return false;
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
      return false;
    applied.push(decision);
    replay.decisions = applied;
  }
  return true;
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
