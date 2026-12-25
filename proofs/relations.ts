import assert from "node:assert/strict";
import {
  effective,
  relationsOf,
  project,
  tracked,
} from "../skills/implement/scripts/decisions.ts";
import {
  exchangeNeeded,
  tokenFor,
  type Stage,
  type Report,
  type Vote,
} from "../skills/implement/scripts/evidence.ts";
import { answer, emptyProof } from "../skills/implement/tests/_panel.ts";
import {
  finding,
  missing,
  optional,
  required,
} from "../skills/implement/tests/_evidence.ts";

const keys = ["1-self-1", "1-self-2", "1-self-3"];
const partitions = ["012", "002", "010", "011", "000"];
const states = ["required", "pending", "optional", "watch", "waived", "absent"];
const bad = missing.self.treatments[0];
const good = {
  ...bad,
  current: { verdict: "passes" as const, output: "ok" },
  treatment: "not-shown" as const,
};
const none = { ...bad, current: null, base: null };
const nodes = [0, 1, 2];

function expected(state: string[], groups: string, edges: number[][]) {
  const members = (i: number) => nodes.filter((j) => groups[j] === groups[i]);
  const waived = (i: number) => members(i).some((j) => state[j] === "waived");
  const priorities = (i: number) =>
    new Set(
      members(i)
        .map((j) => state[j])
        .filter((s) => s !== "watch" && s !== "absent"),
    );
  function blocked(i: number, path: number[]): boolean {
    if (waived(i) || path.includes(i)) return false;
    return (
      priorities(i).size > 1 ||
      priorities(i).has("pending") ||
      members(i).some((j) =>
        edges[j].some((k) => blocked(k, [...path, ...members(i)])),
      )
    );
  }
  return nodes
    .filter((i) => state[i] === "required" && !waived(i) && !blocked(i, []))
    .map((i) => keys[i])
    .join();
}

function panelOf(
  cases: Report[],
  choices: Partial<Vote>[],
  monitored: Report[],
) {
  function stage(phase: Stage["phase"]) {
    const votes = cases.map((c, i) =>
      answer({ ...c, token: tokenFor("d", phase, c) }, choices[i]),
    );
    return { phase, cases, votes: { self: votes, independent: votes } };
  }
  const stages = [stage("initial")];
  if (exchangeNeeded(stages)) stages.push(stage("reconsider"));
  return { context: "d", lines: [finding.quote], scope: {}, stages, monitored };
}

interface Scenario {
  history: Record<string, unknown>[];
  replay: Record<string, unknown>[];
  next: ReturnType<typeof tracked>;
}

function start(
  mask: number,
  before: string,
  edges: number[][],
  transition?: string,
): Scenario {
  const cases = keys.map((key, i): Report => ({
    key,
    side: "self",
    origin: "new",
    finding: {
      ...finding,
      condition: key,
      ...((mask >> i) & 1 ? { proof: emptyProof } : {}),
    },
    check: (mask >> i) & 1 ? none : transition ? bad : good,
  }));
  const panel = panelOf(
    cases,
    nodes.map((i) => ({
      ...(transition ? {} : optional),
      duplicate: +before[i] === i ? "" : keys[+before[i]],
      depends_on: edges[i].map((j) => keys[j]),
    })),
    [],
  );
  const source = {
    ...missing,
    self: {
      findings: cases.map((c) => c.finding),
      treatments: cases.map((c) => c.check),
    },
  };
  const first = { ...source, panel, ...project(panel, [], source) };
  const history: Record<string, unknown>[] = [first];
  function advance(groups: string, settle: boolean) {
    const reports = tracked(history.at(-1)!, "d", history).map((c, i) => ({
      ...c,
      check: (mask >> i) & 1 ? none : settle ? good : bad,
    }));
    const stage = panelOf(
      reports,
      reports.map((c, i) => ({
        ...(settle ? optional : {}),
        separation: c.prior_duplicate && !settle ? "Distinct trigger" : "",
        duplicate: +groups[i] === i ? "" : keys[+groups[i]],
      })),
      [],
    );
    const source = {
      ...missing,
      round: history.length + 1,
      tree: "tree" + history.length,
      self: missing.independent,
    };
    history.push({
      ...source,
      panel: stage,
      ...project(stage, history, source),
    });
  }
  if (transition) {
    if (before !== "012") advance("012", false);
    advance(transition, true);
  }
  return {
    history,
    replay: JSON.parse(JSON.stringify(history)) as typeof history,
    next: tracked(history.at(-1)!, "d", history),
  };
}

const [shard = 0, workers = 1] = process.argv.slice(2).map(Number);
assert(Number.isInteger(workers) && workers > 0 && 64 % workers === 0);
assert(Number.isInteger(shard) && shard >= 0 && shard < workers);

function verify(before: string, after: string): number {
  let checked = 0;
  for (let mask = shard; mask < 64; mask += workers) {
    let bit = 0;
    const edges = nodes.map((i) =>
      nodes.filter((j) => i !== j && mask & (1 << bit++)),
    );
    const cache = new Map<number, ReturnType<typeof start>>();
    for (let n = 0; n < 216; n++) {
      checked++;
      const state = nodes.map((i) => states[Math.floor(n / 6 ** i) % 6]);
      const active = nodes.filter(
        (i) => !["absent", "watch"].includes(state[i]),
      );
      const absent = nodes.reduce(
        (m, i) => (state[i] === "absent" ? m | (1 << i) : m),
        0,
      );
      const multi =
        before !== after &&
        (active.length < 3 ||
          nodes.some(
            (i) =>
              +before[i] !== i && +after[i] !== i && before[i] !== after[i],
          ));
      const { history, replay, next } = cache.getOrInsertComputed(
        absent + Number(multi) * 8,
        () => start(absent, before, edges, multi ? after : undefined),
      );
      const index = (key: string) => keys.indexOf(key);
      const monitored = next
        .filter((c) => state[index(c.key)] === "watch")
        .map((c) => ({ ...c, check: good }));
      const cases = next
        .filter((c) => active.includes(index(c.key)))
        .map((c) => ({ ...c, check: bad }));
      const choices = cases.map((c) => {
        const i = index(c.key);
        const old = c.prior_duplicate?.key;
        const separate = old && after[index(old)] !== after[i];
        const leader = active.find((j) => after[j] === after[i]);
        return {
          ...(state[i] === "required"
            ? required
            : state[i] === "optional"
              ? optional
              : {}),
          duplicate:
            leader === undefined || leader === i || (old && !separate)
              ? ""
              : keys[leader],
          separation: separate ? "Different trigger" : "",
        };
      });
      if (choices.some((c) => c.duplicate && c.separation))
        throw Error("Invalid transition");
      const round = history.length + 1;
      const fresh: Report[] = next.length
        ? []
        : [
            {
              key: round + "-self-1",
              side: "self",
              origin: "new",
              finding,
              check: good,
            },
          ];
      const panel = panelOf(
        [...cases, ...fresh],
        [...choices, ...fresh.map(() => optional)],
        monitored,
      );
      const src = {
        ...missing,
        round,
        tree: "final",
        self: {
          findings: fresh.map((c) => c.finding),
          treatments: fresh.map((c) => c.check),
        },
      };
      const decisions = active
        .filter(
          (i) =>
            state[i] === "waived" &&
            !active.some(
              (j) => j < i && state[j] === "waived" && after[j] === after[i],
            ),
        )
        .map((i) => ({
          key: keys[i],
          judgment: "waive",
          reason: "Outside scope",
        }));
      const want = expected(state, after, edges);
      for (const mode of ["live", "replay"] as const) {
        const data =
          mode === "live"
            ? { history, panel }
            : {
                history: replay,
                panel: JSON.parse(JSON.stringify(panel)) as typeof panel,
              };
        const record = {
          ...src,
          panel: data.panel,
          ...project(data.panel, data.history, src),
          decisions,
        };
        const { group, links } = relationsOf(record);
        const got = effective(record)
          .repairable.map((item) => item.key)
          .join();
        const same = nodes.every((i) =>
          nodes.every(
            (j) =>
              (group(keys[i]) === group(keys[j])) === (after[i] === after[j]),
          ),
        );
        const direct = nodes.every(
          (i) =>
            (links.get(keys[i])?.depends_on ?? []).join() ===
            edges[i].map((j) => keys[j]).join(),
        );
        if (got !== want || !same || !direct)
          assert.fail(
            JSON.stringify({
              before,
              after,
              state,
              edges,
              want,
              got,
              direct,
              groups: keys.map(group),
              mode,
            }),
          );
      }
    }
  }
  return checked;
}
let checked = 0;
for (const before of partitions)
  for (const after of partitions) checked += verify(before, after);
assert.equal(checked, 345600 / workers);
console.log(checked);
