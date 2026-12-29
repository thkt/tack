import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import { canAccept, stepStop } from "../../../../proofs/tla/rules.ts";
import * as fc from "fast-check";
import { nextCaptureNumber } from "../../scripts/capture/capture.ts";
import {
  addUsage,
  maxUsage,
  NO_USAGE,
  usageSince,
} from "../../scripts/usage.ts";
import { failedCheckOf, passedCheckFor } from "../../scripts/check.ts";
import {
  finishedSessionOf,
  implementStateOf,
  lastOf,
} from "../../scripts/launch/state.ts";
import {
  introducedMatches,
  type Judgment,
  type Match,
} from "../../scripts/proof.ts";
import { boundedNext } from "../../scripts/workflow.ts";
import {
  convergenceStop,
  reviewOrderProblem,
  reviewPlan,
} from "../../scripts/review/history.ts";
import { priorityOf } from "../../scripts/review/evidence.ts";
import { effective } from "../../scripts/review/decisions.ts";
import { recheckOf } from "../../scripts/review/rechecks.ts";
import { type Found } from "../../scripts/review/scope.ts";

const SAME_TEXT_FIRST: Match = {
  file: "a.ts",
  text: "x",
  line: 1,
  end_line: 1,
};
const SAME_TEXT_SECOND: Match = {
  file: "a.ts",
  text: "x",
  line: 5,
  end_line: 5,
};
const OTHER_TEXT: Match = { file: "b.ts", text: "y", line: 2, end_line: 2 };
const UNIVERSE = [SAME_TEXT_FIRST, SAME_TEXT_SECOND, OTHER_TEXT];

const listsUpTo = (length: number): Match[][] =>
  length === 0
    ? [[]]
    : [
        [],
        ...listsUpTo(length - 1).flatMap((list) =>
          UNIVERSE.map((match) => [...list, match]),
        ),
      ];

const subsets = UNIVERSE.reduce<Match[][]>(
  (sets, match) => [...sets, ...sets.map((set) => [...set, match])],
  [[]],
);

const countOf = (matches: Match[], key: Match) =>
  matches.filter((m) => m.file === key.file && m.text === key.text).length;

const exceeds = (matches: Match[], base: Match[]) =>
  matches.some((m) => countOf(matches, m) > countOf(base, m));

const checkDifference = (base: Match[], current: Match[]) => {
  const expected = current.filter(
    (m, i) => countOf(current.slice(0, i), m) >= countOf(base, m),
  );
  assert.deepEqual(introducedMatches(base, current), expected);
};

test("review / a different key between matches leaves the later line", () => {
  const current = [SAME_TEXT_FIRST, OTHER_TEXT, SAME_TEXT_SECOND];
  assert.deepEqual(
    introducedMatches([SAME_TEXT_FIRST], current).map((m) => m.line),
    [2, 5],
  );
});

test("review / consecutive matches leave the later line", () => {
  const current = [SAME_TEXT_FIRST, SAME_TEXT_SECOND];
  assert.deepEqual(
    introducedMatches([SAME_TEXT_FIRST], current).map((m) => m.line),
    [5],
  );
});

test("review / each base occurrence consumes the earliest remaining match of the same file and text", async () => {
  const lists = listsUpTo(3);
  for (const base of lists)
    for (const current of lists) checkDifference(base, current);
  const part = fc.constantFrom(
    "",
    "a",
    "b",
    "a\nb",
    "b\nc",
    "c",
    "\0",
    "日本語",
  );
  const matches = fc.array(
    fc
      .record({ file: part, text: part, line: fc.nat() })
      .map((m) => ({ ...m, end_line: m.line })),
  );
  await fc.assert(fc.property(matches, matches, checkDifference), {
    seed: 144,
    numRuns: 2000,
  });
});

const fails = (matches: Match[]): Judgment => ({
  verdict: "fails",
  output: "",
  matches,
});
const PASSES: Judgment = { verdict: "passes", output: "", matches: [] };
const UNRUNNABLE: Judgment = {
  verdict: "unrunnable",
  reason: "timeout",
  output: "",
};

const JUDGMENTS = [PASSES, UNRUNNABLE, ...subsets.map(fails)];

const FOUNDS: (Found & { inScope: Match[] })[] = [
  { failed: "git diff did not run", inScope: [] },
  ...subsets.map((inScope) => ({
    scope: Map.groupBy(inScope, (match) => match.file),
    inScope,
  })),
];

const SCOPE_RECORDS: [boolean, Record<string, unknown>][] = [
  [true, { basis: "in-scope", in_scope: [] }],
  [false, { basis: "in-scope" }],
  [false, { basis: "proven", in_scope: [] }],
  [false, { basis: "proven" }],
];

const matchesOf = (judgment: Judgment): Match[] =>
  judgment.verdict === "fails" ? (judgment.matches ?? []) : [];

function reviewKind(mask: number, changed: boolean) {
  const bit = (n: number) => (mask & (1 << n)) !== 0;
  const stored = {
    reviews: [
      {
        round: 1,
        issue_digest: "d",
        tree: "tip",
        verdict: bit(0) ? "rejected" : "accepted",
        pending: bit(1) ? [{ key: "question" }] : [],
        required: bit(2) ? [{ key: "fix" }] : [],
      },
    ],
  };
  return reviewPlan(stored, "d", changed ? "edited" : "tip").kind;
}

test("review / only a current review without outstanding work can advance", () => {
  for (let mask = 0; mask < 8; mask++) {
    const bit = (n: number) => (mask & (1 << n)) !== 0;
    assert.equal(
      reviewKind(mask, false) === "accept",
      canAccept(bit(0), bit(1), bit(2)),
      `TLA-ts review mask=${mask}`,
    );
    assert.equal(reviewKind(mask, true), bit(1) ? "refresh" : "review");
  }
});

test("review / recheckOf judges a required finding from its proof alone, for every combination of proof kind, basis, base, earlier, and current result, and of changed lines", async () => {
  const lean =
    process.env.TACK_PROOFS === "1"
      ? execFileSync(
          "lean",
          ["+leanprover/lean4:v4.37.1", "--run", "proofs/Review.lean"],
          { encoding: "utf8" },
        )
          .trim()
          .split("\n")
      : null;
  const covered = new Set<number>();
  let cases = 0;
  for (const kind of ["test", "ast-grep"]) {
    for (const [scoped, recorded] of SCOPE_RECORDS) {
      for (const base of JUDGMENTS) {
        for (const earlier of subsets) {
          for (const now of JUDGMENTS) {
            for (const found of FOUNDS) {
              cases += 1;
              let scopeCalls = 0;
              const scope = async (): Promise<Found> => {
                scopeCalls += 1;
                return found;
              };
              const entry = {
                key: "1-self-1",
                proof: { kind },
                base,
                current: fails(earlier),
                ...recorded,
              };
              const recheck = await recheckOf(entry, now, scope);
              const label = JSON.stringify({
                kind,
                scoped,
                base,
                earlier,
                now,
                inScope: found.inScope,
                failed: "failed" in found,
                recheck,
              });
              const current = matchesOf(now);
              const beyondBase = exceeds(current, matchesOf(base));
              if (lean && now.verdict === "fails") {
                const bits = [
                  kind === "test",
                  scoped,
                  "failed" in found,
                  current.some((m) => found.inScope.includes(m)),
                  exceeds(earlier, matchesOf(base)),
                  beyondBase,
                  current.length > 0,
                ];
                const mask = bits.reduce(
                  (n, value, i) => n + (value ? 2 ** i : 0),
                  0,
                );
                covered.add(mask);
                assert.equal(recheck.state, lean[mask], label);
              }
              const scopeRead =
                kind === "ast-grep" && scoped && now.verdict === "fails";
              assert.equal(recheck.key, "1-self-1", label);
              assert.equal(recheck.current, now, label);
              assert.notEqual(recheck.reason, "", label);
              assert.equal(scopeCalls, scopeRead ? 1 : 0, label);
              if (now.verdict === "unrunnable")
                assert.equal(recheck.state, "unrunnable", label);
              else if (now.verdict === "passes") {
                assert.equal(recheck.state, "fixed", label);
                assert.deepEqual(
                  recheck.out_of_scope,
                  scoped ? [] : undefined,
                  label,
                );
              } else if (kind === "test")
                assert.equal(recheck.state, "open", label);
              else if (scoped && "failed" in found)
                assert.equal(recheck.state, "unrunnable", label);
              else if (scoped) {
                const touched = current.filter((match) =>
                  found.inScope.includes(match),
                );
                assert.equal(
                  recheck.state,
                  touched.length === 0 && !beyondBase ? "fixed" : "open",
                  label,
                );
                assert.deepEqual(recheck.in_scope, touched, label);
                assert.deepEqual(
                  recheck.out_of_scope,
                  current.filter((match) => !found.inScope.includes(match)),
                  label,
                );
              } else {
                const left = exceeds(earlier, matchesOf(base))
                  ? beyondBase
                  : current.length > 0;
                assert.equal(recheck.state, left ? "open" : "fixed", label);
              }
            }
          }
        }
      }
    }
  }
  if (lean) {
    assert.equal(covered.size, 64);
    let index = 128;
    const choices = ["required", "pending", "optional"] as const;
    for (const a of choices)
      for (const b of choices)
        for (const conflict of [false, true]) {
          assert.equal(priorityOf(a, b, conflict), lean[index++]);
        }
    for (let mask = 0; mask < 32; mask++) {
      const bit = (n: number) => (mask & (1 << n)) !== 0;
      if (mask < 8) {
        const pending = [{ key: "a" }, { key: "b" }];
        const evidence = pending.map(({ key }) => {
          const vote = {
            quote: "contract",
            expected: key === "a" || bit(2) ? "2" : "3",
          };
          return {
            key,
            identity: bit(1) ? "first" : key,
            confirmed: [vote, vote],
          };
        });
        const decisions = [{ key: bit(0) ? "a" : "b", judgment: "require" }];
        const result = effective({ pending, evidence, decisions });
        assert.equal(
          result.required.some((entry) => entry.key === "a")
            ? "required"
            : "pending",
          lean[index + 16 + mask],
        );
      }
      if (mask < 16)
        assert.equal(reviewKind(mask, bit(1) && bit(3)), lean[index + mask]);
    }
    for (let mask = 0; mask < 32; mask++) {
      const bit = (n: number) => (mask & (1 << n)) !== 0;
      const vote = {
        quote: "contract",
        expected: "2",
        valid: bit(1),
        current: bit(4) ? "passes" : "fails",
      };
      const evidence = ["a", "b"].map((key, i) => ({
        key,
        identity: "a",
        confirmed: [vote, vote],
        depends_on: bit(2 + i) ? ["order"] : [],
      }));
      const pending = [{ key: "a" }, { key: "b" }, { key: "order" }];
      const decisions = bit(0) ? [{ key: "a", judgment: "require" }] : [];
      const active = effective({ evidence, pending, decisions });
      assert.equal(
        String(active.repairable.some((item) => item.key === "a")),
        lean[index + 24 + mask],
      );
    }
  }
  assert.equal(
    cases,
    2 *
      SCOPE_RECORDS.length *
      JUDGMENTS.length *
      subsets.length *
      JUDGMENTS.length *
      FOUNDS.length,
  );
});

test("convergence / only an uninterrupted review history starting at round one can advance", () => {
  const rows = process.env.TACK_REVIEW_ORDER?.split(",");
  let sequences: number[][] = [[]];
  for (let length = 0; length <= 4; length++) {
    const expected = Array.from({ length }, (_, i) => i + 1);
    for (const rounds of sequences) {
      const valid = !reviewOrderProblem({
        reviews: rounds.map((round) => ({ round })),
      });
      const label = JSON.stringify(rounds);
      assert.equal(valid, isDeepStrictEqual(rounds, expected), label);
      if (rows) assert.equal(String(valid), rows.shift(), label);
    }
    sequences = sequences.flatMap((seq) =>
      [0, 1, 2, 3, 4].map((n) => [...seq, n]),
    );
  }
  if (rows) assert.equal(rows.length, 0);
  assert.equal(reviewOrderProblem({}), null);
  for (const reviews of [
    null,
    {},
    [null],
    [{}],
    [{ round: "1" }],
    [{ round: 1 }, {}, { round: 3 }],
  ]) {
    assert.equal(
      reviewOrderProblem({ reviews })?.reason,
      "review-inconsistent",
      JSON.stringify(reviews),
    );
  }
});

test("convergence / only new counterexamples on the same line and base outcome count once per matching round", () => {
  const rows = process.env.TACK_CONVERGENCE?.split(",");
  for (let mask = 0; mask < 4096; mask++) {
    const bit = (n: number) => (mask & (1 << n)) !== 0;
    const prior = bit(3) ? "unrunnable" : "fails";
    const base = ["fails", "unrunnable", "passes", null][(mask >> 4) & 3];
    const entry = {
      quote: "line",
      basis: "quoted",
      proof: { kind: "test" },
      base: { verdict: prior },
      current: { verdict: "fails" },
    };
    const history = [0, 1, 2].map((i) => ({
      round: i + 1,
      issue_digest: bit(i) ? "d" : i ? "old" : undefined,
      required: [
        { ...entry, key: String(i) },
        { ...entry, key: `duplicate-${i}` },
      ],
    }));
    const latest = {
      round: 4,
      issue_digest: "d",
      required: [
        {
          key: "latest",
          base: base && { verdict: base },
          current: { verdict: bit(6) ? "fails" : "unrunnable" },
          basis: bit(7) ? "quoted" : "proven",
          quote: bit(8) ? (bit(11) ? "line" : "other") : " ",
          proof: { kind: bit(9) ? "test" : "ast-grep" },
          reopened: bit(10) ? [] : [{}],
        },
      ],
    };
    const result = convergenceStop(".", { reviews: [...history, latest] });
    const hits =
      history.length - 1 - history.findLastIndex((r) => r.issue_digest !== "d");
    const expected =
      hits >= 2 && prior === base && bit(6) && [7, 8, 9, 10, 11].every(bit);
    const label = `mask=${mask}`;
    if (rows) assert.equal(String(result !== null), rows[mask], label);
    if (expected) {
      assert.ok(
        result?.kind === "stop" && result.reason === "not-settling",
        label,
      );
      assert.ok(result.detail.startsWith(`${hits + 1} review rounds`), label);
    } else assert.equal(result, null, label);
  }
});

test("budget / terminal decisions win, then the 20-step limit, then consecutive repetition", () => {
  const actions = [
    "implement",
    "reread",
    "continue",
    "review",
    "capture",
    "repair",
  ] as const;
  const rows = process.env.TACK_BUDGET?.split(",");
  const decisions = [
    ...actions.map((action) => ({ kind: "call", action }) as const),
    { kind: "stop", reason: "stopped", detail: "original" },
    { kind: "done" },
  ] as const;
  for (let used = 0; used <= 20; used++) {
    for (const previous of used ? actions : [undefined]) {
      const steps = previous
        ? Array.from({ length: used }, (_, i) => ({
            action:
              actions[
                (actions.indexOf(previous) + used - i - 1) % actions.length
              ],
          }))
        : [];
      for (const next of decisions) {
        const result = boundedNext(next, steps, ".");
        const actual = result.kind === "stop" ? result.reason : result.kind;
        const label = JSON.stringify({ used, previous, next });
        if (rows) assert.equal(actual, rows.shift(), label);
        const stop =
          next.kind === "call"
            ? stepStop(used, next.action === previous)
            : null;
        if (stop === null) assert.deepEqual(result, next, label);
        else assert.equal(actual, stop, label);
      }
    }
  }
  if (rows) assert.equal(rows.length, 0);
});

test("session / the session state and resumable id agree for every combination of the two record predicates", () => {
  const phases = process.env.TACK_PHASES?.split(",");
  for (const [session_id, validId] of [
    [undefined, false],
    [null, false],
    ["", false],
    [" ", false],
    [12, false],
    ["s", true],
    [" abc ", true],
  ] as const) {
    for (const [at, hasCompletion] of [
      [undefined, false],
      [null, false],
      [1, false],
      ["", true],
      ["date", true],
    ] as const) {
      const stored = { implement: { session_id, at } };
      const expected = validId
        ? hasCompletion
          ? "finished"
          : "unfinished"
        : "none";
      if (phases)
        assert.equal(
          phases[Number(validId) * 2 + Number(hasCompletion)],
          expected,
        );
      assert.equal(implementStateOf(stored), expected, JSON.stringify(stored));
      assert.equal(
        finishedSessionOf(stored),
        expected === "finished" ? session_id : null,
      );
    }
  }
  for (const implement of [undefined, null, [], "session", 1, false]) {
    assert.equal(implementStateOf({ implement }), "none");
  }
});

test("check / only the last check can fail the turn or certify the requested tree", async () => {
  const check = fc.record({
    isolated: fc.option(fc.boolean()),
    tree: fc.constantFrom("", "a", "b"),
    outcome: fc.constantFrom("passed", "failed"),
    exit_code: fc.constantFrom(0, 1, null),
  });
  await fc.assert(
    fc.property(fc.array(fc.option(check)), (checks) => {
      const last = checks.at(-1);
      assert.equal(
        failedCheckOf({ checks }),
        last?.outcome === "failed" ? last : null,
      );
      for (const tree of ["", "a", "b"]) {
        const certified =
          last?.outcome === "passed" &&
          last.exit_code === 0 &&
          last.isolated === true &&
          tree !== "" &&
          last.tree === tree;
        assert.equal(
          passedCheckFor(lastOf({ checks }, "checks"), tree),
          certified,
        );
      }
    }),
    { seed: 145, numRuns: 1000 },
  );
});

test("usage / usage deltas count each token once even if a later reading drops", async () => {
  const reading = fc.record({
    input_tokens: fc.nat(),
    cached_input_tokens: fc.nat(),
    output_tokens: fc.nat(),
  });
  const total = (readings: (typeof NO_USAGE)[]) => {
    let baseline = NO_USAGE;
    let sum = NO_USAGE;
    for (const value of readings) {
      sum = addUsage(sum, usageSince(value, baseline));
      baseline = maxUsage(baseline, value);
    }
    return sum;
  };
  const rows = process.env.TACK_USAGE?.split(",");
  if (rows) {
    const values = [0, 1, 2, 3];
    for (const a of values)
      for (const b of values)
        for (const c of values) {
          const readings = [a, b, c].map((input_tokens) => ({
            ...NO_USAGE,
            input_tokens,
          }));
          assert.equal(
            String(total(readings).input_tokens),
            rows.shift(),
            JSON.stringify(readings),
          );
        }
    assert.equal(rows.length, 0);
  }
  await fc.assert(
    fc.property(fc.array(reading), (readings) => {
      const sum = total(readings);
      for (const key of Object.keys(sum) as (keyof typeof sum)[]) {
        assert.equal(sum[key], Math.max(0, ...readings.map((r) => r[key])));
      }
    }),
    { seed: 146, numRuns: 1000 },
  );
});

test("capture / a capture receives a fresh positive safe number across both histories", async () => {
  const ids = fc.array(
    fc.oneof(
      fc.integer({ min: 1, max: 12 }),
      fc.constantFrom(null, "1", 0, -1, 1.5, Number.MAX_SAFE_INTEGER, 2 ** 53),
    ),
  );
  await fc.assert(
    fc.property(ids, ids, (shots, reviews) => {
      const n = nextCaptureNumber({
        captures: shots.map((n) => ({ n })),
        reviews: reviews.map((capture) => ({ capture })),
      });
      assert.ok(Number.isSafeInteger(n) && n > 0);
      assert.ok(!shots.includes(n) && !reviews.includes(n));
      const highest = Math.max(
        0,
        ...[...shots, ...reviews].filter(
          (id): id is number =>
            typeof id === "number" && Number.isSafeInteger(id),
        ),
      );
      if (highest < Number.MAX_SAFE_INTEGER) assert.equal(n, highest + 1);
      else
        for (let i = 1; i < n; i++)
          assert.ok(shots.includes(i) || reviews.includes(i));
    }),
    { seed: 312, numRuns: 2000 },
  );
});
