/// <reference types="node" />
import {
  candidates,
  sealedTrial,
  trialProblem,
  type Trial,
} from "./improvements.ts";
import { STATES } from "./prompts.ts";
import { isDeepStrictEqual } from "node:util";
import { basisOf, type Finding, type Treated } from "./treatments.ts";
import {
  validMeasurement,
  consistentRecheck,
  type Recheck,
  rerunByProof,
} from "./rechecks.ts";
import {
  duplicateDecision,
  differentOutcome,
  type Vote,
  type Assessment,
  checkVotes,
  competing,
  consensus,
  exchangeNeeded,
  needsProposalExchange,
  revisionOf,
  evidenceSeal,
  type Report,
  type Stage,
} from "./evidence.ts";
import { readJson, treeHash } from "../../_lib/gate_record.ts";
import {
  SIDES,
  type Side,
  agreedIssueOf,
  guide,
  lastOf,
  listOf,
  nonEmpty,
  objectOf,
  type Prepared,
  type Problem,
  type Result,
  resumeWith,
  sha256,
  stopped,
  writeLaunch,
} from "./launch-state.ts";
import type { Judgment } from "./proof.ts";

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

const carriedSeal = (recheck: unknown, { key, identity, facts }: Item) =>
  digest(recheck, key, identity, facts);

const assessmentsOf = (record: Item) => [
  ...items(record, "evidence"),
  ...items(record, "carried_evidence"),
];

export function relationsOf(record: Item) {
  const links = new Map<
    unknown,
    { identity: unknown; depends_on: string[]; possible_duplicates: unknown[] }
  >();
  for (const entry of [
    ...items(record, "dependency_links"),
    ...assessmentsOf(record),
  ]) {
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

export function groupOf(record: Item) {
  return relationsOf(record).group;
}

function sharesDecision(record: Item, group = groupOf(record)) {
  const votes = new Map(
    assessmentsOf(record).map((item) => [
      item.key,
      items(item, "confirmed") as unknown as Vote[],
    ]),
  );
  return (key: unknown, other: unknown) => {
    if (key === other) return true;
    if (group(key) !== group(other)) return false;
    const a = votes.get(key) ?? [];
    const b = votes.get(other) ?? [];
    if (!a.length || !b.length) return true;
    return (
      a.length === SIDES.length &&
      b.length === SIDES.length &&
      [...a, ...b].every(
        (vote) =>
          typeof vote.quote === "string" &&
          typeof vote.expected === "string" &&
          !differentOutcome(a[0], vote),
      )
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

export function effective(record: Item): EffectiveReview {
  const required = items(record, "required");
  const pending = items(record, "pending");
  const waived = new Map<unknown, Item>();
  const assessments = assessmentsOf(record);
  const { links, group } = relationsOf(record);
  for (const item of items(record, "evidence")) {
    if (item.inherited) waived.set(item.key, item);
  }
  const shares = sharesDecision(record, group);
  for (const decision of items(record, "decisions")) {
    const { key, judgment } = decision;
    const targets = new Set([
      key,
      ...assessments
        .filter((other) => shares(key, other.key))
        .map((other) => other.key),
    ]);
    if (judgment === "require")
      required.push(...pending.filter((entry) => targets.has(entry.key)));
    if (judgment === "waive")
      for (const target of targets) waived.set(target, decision);
  }
  const waiting = pending.filter(
    (item) => !waived.has(item.key) && !required.includes(item),
  );
  const blocked = new Set(waiting.map((item) => group(item.key)));
  const passed = new Set(
    assessments
      .filter((entry) => {
        const votes = items(entry, "confirmed");
        return (
          !entry.unverified &&
          votes.length === SIDES.length &&
          votes.every(
            (vote) => vote.valid === true && vote.current === "passes",
          )
        );
      })
      .map((entry) => entry.key),
  );
  for (const item of required)
    if (objectOf(item.current)?.verdict === "passes") passed.add(item.key);
  const selected = new Set(
    items(record, "decisions")
      .filter((d) => d.judgment === "require")
      .map((d) => d.key),
  );
  const open = required.filter(
    (item) =>
      !waived.has(item.key) &&
      (!passed.has(item.key) || selected.has(item.key)),
  );
  const remaining = assessments.filter((entry) => !waived.has(entry.key));
  const invalid = new Set(
    remaining
      .filter(
        (entry) =>
          entry.unverified ||
          items(entry, "confirmed").some((v) => v.valid === false),
      )
      .map((entry) => group(entry.key)),
  );
  const unverified = open.filter(
    (item) => passed.has(item.key) || invalid.has(group(item.key)),
  );
  for (const item of unverified) blocked.add(group(item.key));
  const excluded = new Set(Array.from(waived.keys(), group));
  for (let size = -1; size !== blocked.size;) {
    size = blocked.size;
    for (const [key, link] of links) {
      if (excluded.has(group(key)) && !open.some((item) => item.key === key))
        continue;
      if (
        [...link.depends_on, ...link.possible_duplicates].some((k) =>
          blocked.has(group(k)),
        )
      )
        blocked.add(group(key));
    }
  }
  return {
    required: open,
    unverified,
    repairable: open.filter((item) => !blocked.has(group(item.key))),
    pending: waiting,
    waived,
  };
}

function legacyReference(history: Item[], issue: unknown, entry: Item) {
  const ref = objectOf(entry.inherited);
  const source = agreementPeriod(history, issue).find(
    (record) => record.round === ref?.round,
  );
  return (
    source &&
    entry.identity &&
    items(source, "decisions").some(
      (d) => d.key === ref?.key && d.judgment === "waive",
    ) &&
    assessmentsOf(source).some(
      (item) => item.key === ref?.key && item.identity === entry.identity,
    )
  );
}

export const needsReview = (record: Item | null) =>
  record !== null &&
  (record.verdict === "rejected" ||
    items(record, "decisions").some((item) => item.judgment === "waive"));

export const decisionHistory = (earlier: unknown[], review: Item) => {
  const last = objectOf(earlier.at(-1));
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
  return digest(
    scopeOf(worktree, stored, record),
    record,
    ...(stored.trial ? [stored.trial_seal] : []),
  );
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
    items(assessment, "confirmed").some((v) => v.support === "regression");
  const basis =
    treatment === "in-scope"
      ? treatment
      : quote
        ? "quoted"
        : (basisOf(treatment) ?? (observed ? "observed" : "human"));
  const scoped: Pick<Treated, "in_scope" | "out_of_scope"> =
    basis === "in-scope" ? { in_scope, out_of_scope } : {};
  const pending: { question?: unknown } =
    assessment.priority === "pending" ? { question: assessment.question } : {};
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
    ...scoped,
    ...pending,
  };
}

const requiredAfter = (
  earlier: Record<string, unknown>[],
  settled: ReadonlyMap<unknown, Recheck[]>,
  reviews: Record<Side, { previous: Item[] }>,
) => {
  const open = new Map<unknown, { side: Side; reason: unknown }[]>();
  for (const side of SIDES) {
    for (const { key, state, reason } of reviews[side].previous) {
      if (state === "open")
        open.getOrInsertComputed(key, () => []).push({ side, reason });
    }
  }
  return earlier.flatMap((entry): Record<string, unknown>[] => {
    const rechecked = settled.get(entry.key)?.[0];
    if (rechecked !== undefined) {
      if (rechecked.state !== "open") return [];
      const { in_scope, out_of_scope } = rechecked;
      const scoped = in_scope === undefined ? {} : { in_scope, out_of_scope };
      return [
        {
          ...entry,
          reopened: [{ side: "launch", reason: rechecked.reason }],
          ...scoped,
        },
      ];
    }
    const reopened = open.get(entry.key);
    return reopened ? [{ ...entry, reopened }] : [];
  });
};

function legacyRechecks(prior: Item[], record: Item, issueChanged: boolean) {
  const expected = new Map(
    rerunByProof(prior, issueChanged).map((item) => [item.key, item]),
  );
  const settled = new Map<unknown, Recheck[]>();
  for (const check of items(record, "rechecks")) {
    const source = expected.get(check.key);
    if (!source) return null;
    expected.delete(check.key);
    if (!consistentRecheck(source, check as unknown as Recheck)) return null;
    if (check.state !== "unrunnable")
      settled.set(check.key, [check as unknown as Recheck]);
  }
  return expected.size ? null : settled;
}

export function previousMatches(previous: Item[], keys: readonly unknown[]) {
  const remaining = new Set(keys);
  return (
    previous.every(
      (vote) => remaining.delete(vote.key) && STATES.includes(vote.state),
    ) && remaining.size === 0
  );
}

function legacyCarriesMatch(
  prior: Item[],
  record: Item,
  settled: Map<unknown, Recheck[]>,
  assessed: boolean,
) {
  const judged = prior.filter((entry) => !settled.has(entry.key));
  const previous = (side: Side) =>
    items(objectOf(record[side]) ?? {}, "previous").filter(
      (vote) => assessed || !settled.has(vote.key),
    );
  const reviews = {
    self: { previous: previous("self") },
    independent: { previous: previous("independent") },
  };
  for (const { previous } of Object.values(reviews)) {
    if (
      !previousMatches(
        previous,
        judged.map((entry) => entry.key),
      )
    )
      return false;
  }
  const carried = requiredAfter(prior, settled, reviews);
  const priorKeys = new Set(prior.map((item) => item.key));
  const actual = items(record, "required").filter((item) =>
    assessed
      ? !items(record, "evidence").some((entry) => entry.key === item.key)
      : priorKeys.has(item.key) || listOf(item, "reopened").length,
  );
  return (
    isDeepStrictEqual(actual, carried) &&
    (!carried.length ||
      record.verdict === "rejected" ||
      (!assessed && !Object.hasOwn(record, "verdict")))
  );
}

function validPeriods(stored: Item, reviews: unknown[]) {
  if (stored.agreement_changes === undefined) return true;
  if (!Array.isArray(stored.agreement_changes)) return false;
  let start = 0;
  let reads = 0;
  let current: unknown;
  for (const change of items(stored, "agreement_changes")) {
    const { after, issue_digest, rereads = 0 } = change;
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
      const review = objectOf(reviews[after - 1]);
      const at = Date.parse(String(review?.at));
      const until = objectOf(reviews[after])?.at;
      const lastRead = items(stored, "rereads")
        .slice(0, rereads)
        .findLast((read) => {
          const time = Date.parse(String(read.at));
          return (
            nonEmpty(read.issue_digest) &&
            time > at &&
            (!nonEmpty(until) || time < Date.parse(until))
          );
        });
      current = lastRead?.issue_digest ?? review?.issue_digest;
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

function needsReviews(record: Item, last?: Item) {
  return (
    record.evidence !== undefined ||
    record.panel ||
    record.at ||
    last?.panel ||
    SIDES.some((side) => {
      const review = objectOf(record[side]);
      return review?.findings || review?.treatments;
    })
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
  if (!validPeriods(stored, reviews))
    return {
      reason: "review-inconsistent",
      detail: "Invalid agreement change history",
    };
  const invalidTrial = trialProblem(stored);
  if (invalidTrial) return invalidTrial;
  const repairs = items(stored, "repairs");
  for (const [index, repair] of repairs.entries()) {
    if (!Object.hasOwn(repair, "targets")) continue;
    const review = objectOf(reviews[Number(repair.review_round) - 1]);
    const trial = objectOf(repair.trial);
    const prior = trial && {
      issue_digest: trial.issue_digest,
      agreement_generation: trial.generation,
      repairs: repairs.slice(0, index),
    };
    const targets =
      review && prior
        ? candidates(prior, review).map((entry) => entry.key)
        : review && effective(review).repairable.map((entry) => entry.key);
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
  const earlier: Item[] = [];
  let assessed = false;
  for (const value of reviews) {
    const record = objectOf(value) ?? {};
    const bad = {
      reason: "review-inconsistent",
      detail:
        "Invalid evidence or human decision in review round " + record.round,
    };
    if (
      record.decision_history !==
      decisionHistory(earlier, record).decision_history
    )
      return bad;
    if (
      record.decision_history &&
      (!Array.isArray(record.required) ||
        !nonEmpty(record.tree) ||
        !nonEmpty(record.verdict))
    )
      return bad;
    const history = reviewHistory(stored, earlier.length);
    const last = earlier.at(-1);
    const prior = last ? effective(last) : null;
    if (
      record.empty_seal !== undefined &&
      (!validEmptySeal(worktree, stored, record) ||
        record.panel ||
        record.verdict !== "accepted" ||
        items(record, "required").length ||
        SIDES.some((side) => {
          const reply = objectOf(record[side]);
          return (
            !reply ||
            !Array.isArray(reply.previous) ||
            !previousMatches(items(reply, "previous"), []) ||
            items(reply, "findings").length
          );
        }))
    )
      return bad;
    const reviewed = hasReviews(record);
    if (!reviewed && needsReviews(record, last)) return bad;
    if (reviewed && !record.panel) {
      const mustBeEmpty = last?.panel && record.evidence === undefined;
      const canCarry = prior?.required.length;
      for (const side of SIDES) {
        const review = record[side];
        if (mustBeEmpty && review.findings.length) return bad;
        if (
          !canCarry &&
          items(review, "previous").some((v) => v.state === "open")
        )
          return bad;
      }
    }
    if (record.panel !== undefined || record.panel_seal !== undefined) {
      try {
        const {
          decisions: _,
          decision_history: _history,
          panel_seal,
          ...original
        } = record;
        if (panel_seal !== sealPanel(worktree, stored, original)) return bad;
        const projected = project(
          record.panel as Panel,
          history,
          record,
          "stored",
        );
        if (
          Object.entries(projected).some(
            ([name, value]) => !isDeepStrictEqual(value, record[name]),
          )
        )
          return bad;
      } catch {
        return bad;
      }
      assessed = true;
    } else {
      if (
        last &&
        (last.panel || record.empty_seal !== undefined) &&
        tracked(objectOf(history.at(-1)), String(record.issue_digest), history)
          .length
      )
        return bad;
      if (
        items(record, "rechecks").some(
          (check) =>
            check.state === "open" &&
            !items(record, "required").some((item) => item.key === check.key),
        )
      )
        return bad;
      if (!prior && items(record, "rechecks").length) return bad;
      if (prior) {
        const changed = last?.issue_digest !== record.issue_digest;
        const settled = legacyRechecks(prior.required, record, changed);
        const carried =
          changed && !assessed && !record.self && !record.independent
            ? prior.required.filter((item) => !nonEmpty(item.quote))
            : prior.required;
        if (
          !settled ||
          (carried.length &&
            !legacyCarriesMatch(carried, record, settled, assessed))
        )
          return bad;
      }
      assessed =
        record.evidence !== undefined ||
        (assessed && items(record, "required").length > 0);
      const pending =
        objectOf(history.at(-1))?.issue_digest === record.issue_digest
          ? (prior?.pending ?? [])
          : [];
      const refreshed = items(record, "refreshed");
      if (
        pending.length !== refreshed.length ||
        (pending.length && last?.tree === record.tree)
      )
        return bad;
      if (
        refreshed.some(
          (entry, i) => entry.key !== pending[i].key || !objectOf(entry.check),
        )
      )
        return bad;
      if (record.carried_evidence !== undefined) {
        if (!Array.isArray(record.carried_evidence)) return bad;
        const keys = new Set();
        for (const entry of items(record, "carried_evidence")) {
          const recheck = items(record, "rechecks").find(
            (check) => check.key === entry.key,
          );
          if (
            entry.inherited ||
            keys.has(entry.key) ||
            recheck?.state !== "open" ||
            entry.seal !== carriedSeal(recheck, entry)
          )
            return bad;
          if (
            !prior?.required.some((item) => item.key === entry.key) ||
            !items(record, "required").some((item) => item.key === entry.key)
          )
            return bad;
          keys.add(entry.key);
        }
      }
      if (record.pending !== undefined && !Array.isArray(record.pending))
        return bad;
      if (record.evidence !== undefined) {
        if (
          !reviewed ||
          !Array.isArray(record.evidence) ||
          !Array.isArray(record.required)
        )
          return bad;
        const expected = new Map(
          refreshed.map((entry) => [
            entry.key,
            { side: entry.side, finding: entry.finding, check: entry.check },
          ]),
        );
        for (const side of SIDES) {
          const { findings, treatments } = record[side];
          for (const [index, finding] of findings.entries()) {
            if (!objectOf(finding) || !objectOf(treatments[index])) return bad;
            expected.set(findingKey(Number(record.round), side, index), {
              side,
              finding,
              check: treatments[index],
            });
          }
        }
        const active = [
          ...items(record, "required"),
          ...items(record, "pending"),
        ];
        if (new Set(active.map((item) => item.key)).size !== active.length)
          return bad;
        const keys = new Set();
        for (const entry of items(record, "evidence")) {
          if (
            !nonEmpty(entry.key) ||
            !expected.has(entry.key) ||
            keys.has(entry.key) ||
            !["required", "optional", "pending"].includes(
              String(entry.priority),
            )
          )
            return bad;
          const source = expected.get(entry.key);
          if (
            !source ||
            !Array.isArray(entry.missing) ||
            !Array.isArray(entry.confirmed)
          )
            return bad;
          if (
            entry.seal !== undefined &&
            entry.seal !== evidenceSeal(source.finding, source.check, entry)
          )
            return bad;
          if (entry.seal === undefined && entry.specification !== undefined)
            return bad;
          if ((entry.priority === "pending") !== nonEmpty(entry.question))
            return bad;
          const passed =
            objectOf(objectOf(source.check)?.current)?.verdict === "passes";
          if (
            (entry.priority === "required") !==
            (!passed && !entry.missing.length)
          )
            return bad;
          keys.add(entry.key);
          const list = entry.priority === "pending" ? "pending" : "required";
          if (entry.priority !== "optional") {
            if (
              !objectOf(source.finding) ||
              !objectOf(source.check) ||
              !SIDES.includes(source.side as Side)
            )
              return bad;
            const target = targetOf(
              entry.key,
              source.side as Side,
              source.finding as Finding,
              source.check as Treated,
              entry,
            );
            if (
              !isDeepStrictEqual(
                items(record, list).find((item) => item.key === entry.key),
                target,
              )
            )
              return bad;
          }
          if (
            entry.priority === "optional" &&
            active.some((item) => item.key === entry.key)
          )
            return bad;
          if (
            entry.inherited &&
            (!record.decision_history ||
              !legacyReference(history as Item[], record.issue_digest, entry))
          )
            return bad;
        }
        if (
          keys.size !== expected.size ||
          items(record, "pending").some((item) => !keys.has(item.key))
        )
          return bad;
        for (const item of items(record, "required")) {
          if (
            !keys.has(item.key) &&
            (!items(item, "reopened").length ||
              !prior?.required.some((old) => old.key === item.key))
          )
            return bad;
        }
        const rejecting = active.some(
          (item) =>
            !items(record, "evidence").some(
              (e) => e.key === item.key && e.inherited,
            ),
        );
        if (record.verdict !== (rejecting ? "rejected" : "accepted"))
          return bad;
      } else if (
        record.pending !== undefined ||
        refreshed.length ||
        SIDES.some((side) =>
          items(objectOf(record[side]) ?? {}, "findings").some(
            (finding) => finding.evidence !== undefined,
          ),
        )
      )
        return bad;
    }
    if (record.decisions !== undefined) {
      if (!Array.isArray(record.decisions) || !record.decisions.length)
        return bad;
      const { decisions: _, ...original } = record;
      const replay: Item = { ...original };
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
        replay.decisions = [...items(replay, "decisions"), decision];
      }
    }
    earlier.push(record);
  }
  return null;
}

function validDecision(record: Item, { judgment, key, reason }: Item) {
  const { required, pending } = effective(record);
  const group = groupOf(record);
  if (judgment === "require") {
    const conflicts = new Set([group(key)]);
    for (const entry of assessmentsOf(record))
      if (group(entry.key) === group(key))
        for (const candidate of listOf(entry, "possible_duplicates"))
          conflicts.add(group(candidate));
    if (required.some((item) => conflicts.has(group(item.key)))) return false;
  }
  const targets =
    judgment === "require"
      ? pending
      : judgment === "waive"
        ? [...required, ...pending]
        : [];
  return (
    nonEmpty(reason) &&
    nonEmpty(key) &&
    targets.filter((item) => item.key === key).length === 1
  );
}

export function pendingProblem(pending: Item[]): Problem | null {
  if (!pending.length) return null;
  const detail = pending
    .map((item) => item.key + " " + item.problem + " " + item.question)
    .join("\n");
  return {
    reason: "review-pending",
    detail,
    next: guide("ask", "finding-decision"),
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
    objectOf(reviewHistory(stored).at(-1))?.issue_digest !==
      launch.issue_digest ||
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
  const trial = stored.trial as Trial | undefined;
  if (
    trial
      ? !trial.pending ||
        trial.pending.key !== key ||
        !["require", "waive"].includes(judgment) ||
        !nonEmpty(reason)
      : !validDecision(record, decision)
  )
    return fail({
      reason: "invalid-decision",
      detail:
        "Choose one active key, require for pending or waive for a non-violation, and a nonblank reason.",
    });
  const agreed = agreedIssueOf(launch, gate.root);
  if ("reason" in agreed) return fail(agreed);
  if (
    digest(readJson(launchPath)) !== digest(stored) ||
    treeHash(gate.root) !== record.tree
  )
    return fail({
      reason: "review-stale",
      detail: "The review or worktree changed while checking the Issue.",
    });
  if (trial) {
    writeLaunch(launchPath, {
      ...stored,
      ...sealedTrial({
        ...trial,
        pending: undefined,
        answer: { ...decision, finding: trial.pending },
      }),
    });
    return {
      action: "decide",
      ok: true,
      next: resumeWith(gate.root, "original-state"),
    };
  }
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
      : pendingProblem(active.pending);
  if (remaining) return { action: "decide", ok: true, ...remaining };
  return {
    action: "decide",
    ok: true,
    next: resumeWith(gate.root, "decision-recorded"),
  };
}

export const reviewRoute = (
  rejected: boolean,
  pending: boolean,
  required: boolean,
  changed: boolean,
  improvement = false,
) =>
  pending && changed
    ? "refresh"
    : required
      ? "repair"
      : pending
        ? "stop"
        : rejected
          ? "review"
          : improvement
            ? "repair"
            : "accept";

export interface Panel {
  context: string;
  lines: string[];
  scope: unknown;
  stages: Stage[];
  monitored?: Report[];
  watch_results?: true;
}

export function reviewHistory(
  stored: Item,
  count = listOf(stored, "reviews").length,
) {
  const reviews = listOf(stored, "reviews");
  const history = reviews.slice(0, count);
  if (!count) return history;
  const next = objectOf(reviews[count]);
  let start = 0;
  for (const { after } of items(stored, "agreement_changes")) {
    if (typeof after === "number" && after <= count)
      start = Math.max(start, after);
  }
  for (const read of items(stored, "rereads")) {
    if (
      !nonEmpty(read.at) ||
      !nonEmpty(read.issue_digest) ||
      (nonEmpty(next?.at) && read.at >= next.at)
    )
      continue;
    const index = history.findLastIndex((value) => {
      const record = objectOf(value);
      return nonEmpty(record?.at) && String(record.at) < String(read.at);
    });
    if (
      index >= 0 &&
      objectOf(history[index])?.issue_digest !== read.issue_digest
    )
      start = Math.max(start, index + 1);
  }
  if (start === count)
    return [{ ...objectOf(history.at(-1)), issue_digest: null }];
  return history.slice(start);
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

export function confirmationsOf(
  history: unknown[],
  issue: string,
): Confirmation[] {
  const period = agreementPeriod(history, issue);
  const confirmed = period.filter((record) =>
    listOf(record, "decisions").some(
      (value) => objectOf(value)?.judgment === "require",
    ),
  );
  if (!confirmed.length) return [];
  const waived = new Set(
    period.flatMap((record) => [...effective(record).waived.keys()]),
  );
  return confirmed.flatMap((record) => {
    const shares = sharesDecision(record);
    return items(record, "decisions").flatMap(({ judgment, key, reason }) => {
      if (judgment !== "require" || !nonEmpty(key) || !nonEmpty(reason))
        return [];
      return items(record, "pending")
        .filter((item) => !waived.has(item.key) && shares(key, item.key))
        .map((target) => ({
          round: Number(record.round),
          key: String(target.key),
          selected: key,
          reason,
          target,
        }));
    });
  });
}

export function waiversOf(history: unknown[], issue: string) {
  return agreementPeriod(history, issue).flatMap((record) => {
    const waivers = items(record, "decisions").filter(
      (d) => d.judgment === "waive",
    );
    if (!waivers.length) return [];
    const targets = firstByKey([
      ...items(record, "required"),
      ...items(record, "pending"),
    ]);
    const evidence = firstByKey(assessmentsOf(record));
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
  history: unknown[] = [],
): (ActiveFinding | WatchedFinding)[] {
  if (!last) return [];
  const previous = effective(last);
  const same = last.issue_digest === issue;
  const panel = last.panel as Panel | undefined;
  const stage = panel?.stages.at(-1);
  const reports = firstByKey(stage?.cases ?? []);
  const assessments = firstByKey(assessmentsOf(last));
  const entries = [...previous.required, ...(same ? previous.pending : [])];
  const { links, group } = relationsOf(last);
  const dependenciesOf = (key: unknown) =>
    same
      ? (links.get(key)?.depends_on ?? []).filter(
          (target) => target !== key && !previous.waived.has(target),
        )
      : [];
  const votes = Map.groupBy(stage?.votes.self ?? [], (vote) => vote.key);
  const leaders = new Map<unknown, string>();
  const duplicateOf = (key: string) => {
    if (!same) return undefined;
    const identity = group(key);
    const leader = leaders.getOrInsert(identity, key);
    return leader === key
      ? undefined
      : {
          key: leader,
          prior: [leader, key].flatMap((id) =>
            (votes.get(id) ?? []).map(duplicateDecision),
          ),
        };
  };
  const targets = entries.map((item, index) => {
    const prior_duplicate = duplicateOf(String(item.key));
    const prior_dependencies = dependenciesOf(item.key);
    const prior = reports.get(item.key);
    const finding = prior?.finding ?? (item as unknown as Finding);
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
          items(evidence, "confirmed").some((vote) => vote.valid === false)));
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
  const watches = new Map<string, WatchedFinding>();
  if (!same) return targets;
  const watch = (
    key: string,
    side: Side,
    finding: Finding,
    passed: boolean,
  ) => {
    if (finding.proof?.kind === "test" || finding.proof?.kind === "ast-grep")
      watches.set(key, { key, side, finding, origin: "watch", passed });
  };
  const records = history.length ? history : [last];
  const start = records.findLastIndex((value) => {
    const record = objectOf(value);
    return (
      record?.issue_digest !== issue ||
      Array.isArray(objectOf(record.panel)?.monitored)
    );
  });
  for (const value of records.slice(Math.max(0, start))) {
    const record = objectOf(value)!;
    if (record.issue_digest !== issue) {
      watches.clear();
      continue;
    }
    const panel = record.panel as Panel | undefined;
    if (panel) {
      for (const report of [
        ...(panel.monitored ?? []),
        ...(panel.stages.at(-1)?.cases ?? []),
      ])
        watch(
          report.key,
          report.side,
          report.finding,
          report.check.current?.verdict === "passes",
        );
    } else {
      for (const side of SIDES) {
        const review = objectOf(record[side]) ?? {};
        const checks = items(review, "treatments");
        items(review, "findings").forEach((finding, i) => {
          if (checks[i]?.current)
            watch(
              findingKey(Number(record.round), side, i),
              side,
              finding as unknown as Finding,
              objectOf(checks[i].current)?.verdict === "passes",
            );
        });
      }
      for (const item of items(record, "refreshed")) {
        const finding = objectOf(item.finding);
        if (finding)
          watch(
            String(item.key),
            item.side as Side,
            finding as unknown as Finding,
            objectOf(objectOf(item.check)?.current)?.verdict === "passes",
          );
      }
      for (const item of [
        ...items(record, "required"),
        ...items(record, "pending"),
      ])
        watch(
          String(item.key),
          item.side as Side,
          item as unknown as Finding,
          false,
        );
      for (const check of items(record, "rechecks")) {
        const watched = watches.get(String(check.key));
        if (watched)
          watched.passed = objectOf(check.current)?.verdict === "passes";
      }
    }
    for (const key of effective(record).waived.keys())
      watches.delete(String(key));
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

function validEmptySeal(worktree: string, stored: Item, record: Item) {
  if (record.empty_seal === panelContext(worktree, stored, record)) return true;
  return (
    record.capture === undefined &&
    record.empty_seal ===
      digest(
        scopeOf(worktree, stored, record),
        stored.base,
        record.self,
        record.independent,
      )
  );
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

export function project(
  panel: Panel,
  history: unknown[],
  record: Item,
  sourceKind: "new" | "stored" = "new",
): Projection {
  const { stages, lines, context } = panel;
  const issue = String(record.issue_digest);
  const waivers = waiversOf(history, issue);
  const first = stages[0];
  const last = stages.at(-1)!;
  const trackedCases = tracked(
    objectOf(history.at(-1)),
    issue,
    panel.monitored ? history : [],
  );
  const present = firstByKey(trackedCases);
  const silent = new Set<string>();
  for (const report of panel.monitored ?? []) {
    checkMeasurements(report);
    const source = present.get(report.key);
    if (
      !source ||
      source.origin !== "watch" ||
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
  const watches = panel.watch_results
    ? [...(panel.monitored ?? []), ...(last?.cases ?? [])].flatMap(
        ({ origin, key, check }) =>
          origin === "watch" && check.current
            ? [{ key, state: "watch" as const, current: check.current }]
            : [],
      )
    : [];
  const previous = objectOf(history.at(-1));
  const links: DependencyLink[] = [];
  if (previous?.issue_digest === issue) {
    const prior = relationsOf(previous);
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
    first.phase !== "initial" ||
    expected.length !== first.cases.length ||
    expected.some(({ key, side, finding, origin }, i) => {
      const report = first.cases[i];
      return (
        !!report.needs_correction !==
          ("needs_correction" in expected[i] &&
            !!expected[i].needs_correction) ||
        !isDeepStrictEqual(
          report.pending_corrections,
          "pending_corrections" in expected[i]
            ? expected[i].pending_corrections
            : undefined,
        ) ||
        !isDeepStrictEqual(
          report.pending_faults,
          "pending_faults" in expected[i]
            ? expected[i].pending_faults
            : undefined,
        ) ||
        !isDeepStrictEqual(
          report.prior_candidates,
          "prior_candidates" in expected[i]
            ? expected[i].prior_candidates
            : undefined,
        ) ||
        !isDeepStrictEqual(
          report.prior_duplicate,
          "prior_duplicate" in expected[i]
            ? expected[i].prior_duplicate
            : undefined,
        ) ||
        !isDeepStrictEqual(
          report.prior_dependencies,
          "prior_dependencies" in expected[i]
            ? expected[i].prior_dependencies
            : undefined,
        ) ||
        key !== report.key ||
        side !== report.side ||
        origin !== report.origin ||
        digest(finding) !== digest(report.finding)
      );
    })
  )
    throw Error("Missing or altered report");
  const expectedChecks = new Map(
    rerunByProof(
      previous ? effective(previous).required : [],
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
  const early = needsProposalExchange(first);
  const proposals = early ? stages[1] : first;
  if (
    early &&
    (proposals?.phase !== "reconsider" ||
      digest(proposals.cases) !== digest(first.cases))
  )
    throw Error("Missing proposal exchange");
  const next = stages[1 + Number(early)];
  const verified = next?.phase === "verification" ? next : proposals;
  const superseded = new Set<number>();
  const unresolved = new Set<number>();
  const invalid = new Set<number>();
  let requested = false;
  if (verified.cases.length !== first.cases.length)
    throw Error("Incomplete verification");
  for (const [i, original] of first.cases.entries()) {
    const revision = revisionOf(first, i, proposals);
    const { correction, fault } = revision;
    if (early && competing(first.votes, i)) superseded.add(i);
    if (revision.unresolved) unresolved.add(i);
    const source = expected[i];
    if (
      "needs_correction" in source &&
      source.needs_correction &&
      (!correction || isDeepStrictEqual(correction, original.finding.proof))
    )
      invalid.add(i);
    if (correction || fault) requested = true;
    const actual = verified.cases[i];

    if (verified !== first) checkMeasurements(actual);
    if (
      !isDeepStrictEqual(
        actual.pending_corrections,
        original.pending_corrections,
      ) ||
      actual.needs_correction !== original.needs_correction ||
      !isDeepStrictEqual(actual.pending_faults, original.pending_faults) ||
      !isDeepStrictEqual(actual.prior_candidates, original.prior_candidates) ||
      !isDeepStrictEqual(actual.prior_duplicate, original.prior_duplicate) ||
      !isDeepStrictEqual(
        actual.prior_dependencies,
        original.prior_dependencies,
      ) ||
      !!actual.recheck !== !!original.recheck ||
      digest(actual.finding) !==
        digest({
          ...original.finding,
          proof: correction ?? original.finding.proof,
        }) ||
      actual.key !== original.key ||
      actual.side !== original.side ||
      actual.origin !== original.origin ||
      digest(fault) !== digest(actual.fault?.change) ||
      ((!correction || isDeepStrictEqual(correction, original.finding.proof)) &&
        (!isDeepStrictEqual(actual.check, original.check) ||
          !isDeepStrictEqual(actual.recheck, original.recheck)))
    )
      throw Error("Verification target changed");
  }
  if (requested !== (verified !== proposals))
    throw Error("Incorrect verification phase");
  const evaluated = stages.slice(0, 1 + Number(early) + Number(requested));
  const conflict = exchangeNeeded(evaluated);
  if (
    stages.length !==
      1 + Number(early) + Number(requested) + Number(conflict) ||
    (conflict &&
      (last.phase !== "reconsider" ||
        digest(verified.cases) !== digest(last.cases)))
  )
    throw Error("Invalid reconsideration");
  const confirmations = confirmationsOf(history, issue);
  const unexecuted: [number, Vote][] = [];
  for (const stage of stages) {
    const exchange = stage === proposals && early;
    const discarded =
      sourceKind === "new"
        ? undefined
        : stage === first
          ? superseded
          : exchange
            ? unresolved
            : undefined;
    const requests = checkVotes(
      stage,
      context,
      lines,
      waivers,
      confirmations,
      exchange ? first : undefined,
      discarded,
    );
    unexecuted.push(...requests);
  }
  for (const i of unresolved)
    for (const side of SIDES) {
      unexecuted.push([i, first.votes[side][i]], [i, proposals.votes[side][i]]);
    }
  const answered = new Set<string>();
  for (const { round, key } of confirmations) {
    const index = last.cases.findIndex((item) => item.key === key);
    if (index < 0) continue;
    const original = history
      .map(objectOf)
      .find((record) => record?.round === round);
    const prior =
      original && assessmentsOf(original).find((entry) => entry.key === key);
    if (!prior || prior.unverified || prior.priority !== "pending") continue;
    const votes = items(prior, "confirmed");
    if (
      SIDES.every((side, i) => {
        const vote = last.votes[side][index];
        const previous = votes[i];
        return (
          vote.priority === "pending" &&
          vote.valid &&
          !vote.new_question &&
          (previous?.valid === true ||
            last.cases[index].finding.proof.kind === "none") &&
          previous?.current === vote.current &&
          previous.base === vote.base
        );
      })
    )
      answered.add(key);
  }
  const evidence = consensus(last, unresolved, invalid, unexecuted, answered);
  const previouslyRequired = new Set(
    last.cases.some((item) => item.origin === "watch")
      ? agreementPeriod(history, issue).flatMap((value) => {
          const earlier = objectOf(value);
          if (!earlier || earlier.issue_digest !== issue) return [];
          const active = effective(earlier);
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
