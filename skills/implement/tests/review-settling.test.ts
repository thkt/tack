import assert from "node:assert/strict";
import test from "node:test";
import { convergenceStop } from "../scripts/review-history.ts";
import { currentReviewOf } from "../scripts/review-history.ts";
const LINE = "Preserve evidence";
const OTHER_LINE = "Keep the original";
const TABLE_LINE = "| `run` | 止まる |";
type Entry = Record<string, unknown>;
const counterexample = (
  key: string,
  quote = LINE,
  extra: Entry = {},
): Entry => ({
  key,
  side: "self",

  reopened: [],
  basis: "quoted",
  quote,
  proof: { kind: "test", path: "p.test.ts", content: "c", rule: "" },
  current: { verdict: "fails" },
  base: { verdict: "fails" },
  ...extra,
});

const carried = (key: string, quote = LINE): Entry =>
  counterexample(key, quote, {
    reopened: [{ side: "launch", reason: "still fails" }],
  });

const history = (rounds: Entry[][]) =>
  rounds.map((required, i) => ({ round: i + 1, issue_digest: "A", required }));
const check = (reviews: ReturnType<typeof history>) =>
  convergenceStop(".", { reviews }, reviews.at(-1)!);
const stopped = (reviews: ReturnType<typeof history>) => {
  const result = check(reviews);
  assert.ok(result);
  assert.equal(result.reason, "not-settling");
  return result;
};
const assertRepairs = (reviews: ReturnType<typeof history>) =>
  assert.equal(check(reviews), null);
const settlingDetail = (line: string, hits: string): string =>
  `${hits.split(", ").length} review rounds reported a new required finding that quotes the specification line ${JSON.stringify(line)} with a test proof that fails on the base commit: ${hits}.`;
test("settling permits repair when two counterexamples quoting the same line come from only 2 rounds", () => {
  assertRepairs(
    history([
      [counterexample("1-self-1")],
      [
        counterexample("2-self-1"),
        counterexample("2-independent-1", `- ${LINE}`),
      ],
    ]),
  );
});

test("settling stops when a round quoting only another line comes between the rounds of the same line, naming the rounds of that line", () => {
  const reviews = history([
    [counterexample("1-self-1")],
    [counterexample("2-self-1", OTHER_LINE)],
    [counterexample("3-self-1")],
    [counterexample("4-self-1")],
  ]);
  const out = stopped(reviews);
  assert.equal(
    out.detail,
    settlingDetail(
      LINE,
      "round 1 (1-self-1), round 3 (3-self-1), round 4 (4-self-1)",
    ),
  );
  assert.deepEqual(
    currentReviewOf({ reviews })!.required.map((entry) => entry.key),
    ["4-self-1"],
  );
});

test("settling stops when the latest round also carries an earlier finding besides the counterexample", () => {
  const reviews = history([
    [counterexample("1-self-1")],
    [counterexample("2-self-1"), counterexample("2-independent-1", OTHER_LINE)],
    [carried("2-independent-1", OTHER_LINE), counterexample("3-self-1")],
  ]);
  const out = stopped(reviews);
  assert.equal(
    out.detail,
    settlingDetail(
      LINE,
      "round 1 (1-self-1), round 2 (2-self-1), round 3 (3-self-1)",
    ),
  );
  assert.deepEqual(
    currentReviewOf({ reviews })!.required.map((entry) => entry.key),
    ["2-independent-1", "3-self-1"],
  );
});

test("settling stops on two lines at once names the line first in the latest required, with the first key of that line in each round", () => {
  const reviews = history([
    [counterexample("1-self-1"), counterexample("1-self-2", OTHER_LINE)],
    [
      counterexample("2-self-1", OTHER_LINE),
      counterexample("2-self-2"),
      counterexample("2-independent-1", `- ${OTHER_LINE}`),
    ],
    [counterexample("3-self-1", OTHER_LINE), counterexample("3-self-2")],
  ]);
  const out = stopped(reviews);
  assert.equal(
    out.detail,
    settlingDetail(
      OTHER_LINE,
      "round 1 (1-self-2), round 2 (2-self-1), round 3 (3-self-1)",
    ),
  );
});

test("settling permits repair when 3 rounds each report a quoted test finding failing on the base commit whose quote is blank", () => {
  assertRepairs(
    history([
      [counterexample("1-self-1", " ")],
      [counterexample("2-self-1", " ")],
      [counterexample("3-self-1", " ")],
    ]),
  );
});

test("settling compares a quoted table line after trimming only the whole line, so other spacing inside it makes another line", () => {
  const reviews = history([
    [counterexample("1-self-1", TABLE_LINE)],
    [counterexample("2-self-1", `  ${TABLE_LINE}  `)],
    [counterexample("3-self-1", TABLE_LINE)],
  ]);
  assert.equal(
    stopped(reviews).detail,
    settlingDetail(
      TABLE_LINE,
      "round 1 (1-self-1), round 2 (2-self-1), round 3 (3-self-1)",
    ),
  );
  assertRepairs(
    history([
      [counterexample("1-self-1", TABLE_LINE)],
      [counterexample("2-self-1", TABLE_LINE)],
      [counterexample("3-self-1", "| `run` |  止まる |")],
    ]),
  );
});

test("settling permits repair when 4 rounds report only new required findings that quote no line in 3 rounds", () => {
  assertRepairs(
    history([
      [counterexample("1-self-1")],
      [counterexample("2-self-1", OTHER_LINE)],
      [counterexample("3-self-1", TABLE_LINE)],
      [counterexample("4-self-1", "- 4 つ目の行")],
    ]),
  );
});

test("two matching rounds among three still permit a repair", () => {
  assertRepairs(
    history([
      [counterexample("1-self-1")],
      [counterexample("2-self-1", OTHER_LINE)],
      [counterexample("3-self-1")],
    ]),
  );
});
