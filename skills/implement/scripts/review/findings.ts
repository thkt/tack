import { type Finding } from "./treatments.ts";
import { requiredJudgment, type Report, type Stage } from "./evidence.ts";
import { SIDES, type Side, listOf } from "../launch/state.ts";
import { nonEmpty, objectOf } from "../../../_lib/repository.ts";
type Item = Record<string, unknown>;
export function firstByKey<T extends { key?: unknown }>(entries: T[]) {
  const byKey = new Map<unknown, T>();
  for (const entry of entries) byKey.getOrInsert(entry.key, entry);
  return byKey;
}
export const items = (record: Item, name: string) =>
  listOf(record, name).map((item) => objectOf(item) ?? {});
export const findingKey = (round: number, side: Side, index: number) =>
  `${round}-${side}-${index + 1}`;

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
    const evaluations = listOf(stage, "evaluations");
    items(stage, "cases").forEach((report, i) => {
      const link = links.get(report.key);
      if (!link) return;
      const evaluation = objectOf(evaluations[i]) ?? {};
      link.depends_on = [
        ...new Set(
          [
            ...listOf(report, "prior_dependencies"),
            ...listOf(evaluation, "depends_on"),
          ].map(String),
        ),
      ];
      const leader = objectOf(report.prior_duplicate)?.key;
      if (leader && silent.has(leader) && !evaluation.separation)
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

export const evaluationOf = (entry: Item) =>
  objectOf(listOf(entry, "confirmed")[0]);

function sharesDecision(assessments: Item[], group: Group) {
  const evaluations = new Map(
    assessments.map((item) => [item.key, evaluationOf(item)]),
  );
  return (key: unknown, other: unknown, judgment: "require" | "waive") => {
    if (key === other) return true;
    if (group(key) !== group(other)) return false;
    const a = evaluations.get(key);
    const b = evaluations.get(other);
    if (!a || !b) return true;
    if (
      typeof a.expected !== "string" ||
      typeof b.expected !== "string" ||
      a.expected.trim() !== b.expected.trim()
    )
      return false;
    return (
      (typeof a.quote === "string" && a.quote === b.quote) ||
      (judgment === "require" &&
        requiredJudgment(a.judgment) &&
        requiredJudgment(b.judgment))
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

export function findingAction({
  repairable,
  unverified,
  pending,
}: EffectiveReview) {
  if (repairable.length) return "repair";
  if (unverified.length) return "recheck";
  return pending.length ? "pending" : "clear";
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

export const lacksProof = (entry: Item) =>
  entry.unverified || evaluationOf(entry)?.judgment === "invalid-proof";

export function resolveReview(record: Item) {
  const assessments = assessmentsOf(record);
  const { links, group } = relationsOf(record, assessments);
  const { waived, confirmed, pending, decisions } = humanDecisions(
    record,
    assessments,
    group,
  );
  const confirmedTargets = new Set(confirmed.map(({ target }) => target));
  const waiting = pending.filter(
    (item) => !waived.has(item.key) && !confirmedTargets.has(item),
  );
  const selected = new Set(
    decisions.filter((d) => d.judgment === "require").map((d) => d.key),
  );
  const invalid = new Set(
    assessments
      .filter((entry) => !waived.has(entry.key) && lacksProof(entry))
      .map((entry) => group(entry.key)),
  );
  const open: Item[] = [];
  const unverified: Item[] = [];
  for (const item of [...items(record, "required"), ...confirmedTargets]) {
    if (waived.has(item.key)) continue;
    const passed = objectOf(item.current)?.verdict === "passes";
    if (passed && !selected.has(item.key)) continue;
    open.push(item);
    if (passed || invalid.has(group(item.key))) unverified.push(item);
  }
  function repairable() {
    const blocked = new Set(
      [...waiting, ...unverified].map((item) => group(item.key)),
    );
    if (!blocked.size || !open.length) return open;
    const excluded = new Set(waived.keys().map(group));
    const openKeys = new Set(open.map((item) => item.key));
    const dependents = new Map<unknown, Set<unknown>>();
    for (const [key, link] of links) {
      const owner = group(key);
      if (excluded.has(owner) && !openKeys.has(key)) continue;
      for (const target of [...link.depends_on, ...link.possible_duplicates])
        dependents
          .getOrInsertComputed(group(target), () => new Set<unknown>())
          .add(owner);
    }
    for (const key of blocked)
      for (const dependent of dependents.get(key) ?? []) blocked.add(dependent);
    return open.filter((item) => !blocked.has(group(item.key)));
  }
  const active: EffectiveReview = {
    required: open,
    unverified,
    repairable: repairable(),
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
      verified: SIDES.filter((side) => side in record).map(
        (side) => objectOf(record[side])?.verified,
      ),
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
  const panel = last.panel as Panel | undefined;
  const stage = panel?.stages.at(-1);
  const reports = firstByKey(stage?.cases ?? []);
  const assessments = firstByKey(entriesOfLast);
  const entries = [...previous.required, ...(same ? previous.pending : [])];
  const leaders = new Map<unknown, string>();
  function priorLinks(key: string) {
    if (!same) return {};
    const leader = leaders.getOrInsert(group(key), key);
    const dependencies = links
      .get(key)
      ?.depends_on.filter(
        (target) => target !== key && !previous.waived.has(target),
      );
    return {
      ...(leader !== key && { prior_duplicate: { key: leader } }),
      ...(dependencies?.length && { prior_dependencies: dependencies }),
    };
  }
  const targets = entries.map((item, index) => {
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
          evaluationOf(evidence)?.judgment === "invalid-proof"));
    return {
      key: String(item.key),
      side: item.side as Side,
      finding,
      origin,
      ...(pending_corrections ? { pending_corrections } : {}),
      ...(pending_faults ? { pending_faults } : {}),
      ...(prior_candidates.length ? { prior_candidates } : {}),
      ...priorLinks(String(item.key)),
      ...(needsCorrection ? { needs_correction: true } : {}),
    };
  });
  if (!same) return targets;
  const active = new Set(targets.map((item) => item.key));
  const watches: WatchedFinding[] = [];
  for (const { key, side, finding, check } of Iterator.concat(
    panel?.monitored ?? [],
    stage?.cases ?? [],
  )) {
    if (
      active.has(key) ||
      previous.waived.has(key) ||
      finding.proof.kind === "none"
    )
      continue;
    watches.push({
      key,
      side,
      finding,
      origin: "watch",
      passed: check.current?.verdict === "passes",
      ...priorLinks(key),
    });
  }
  return [...targets, ...watches];
}
