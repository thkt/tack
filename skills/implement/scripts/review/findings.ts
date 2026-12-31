import { type Finding } from "./treatments.ts";
import {
  type Vote,
  requiredJudgment,
  type Report,
  type Stage,
} from "./evidence.ts";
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

export const lacksProof = (entry: Item) =>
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
