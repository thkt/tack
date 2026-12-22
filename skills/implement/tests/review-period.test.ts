import test from "node:test";
import assert from "node:assert/strict";
import { confirmationsOf, tracked, waiversOf } from "../scripts/decisions.ts";
import { convergenceStop } from "../scripts/review-history.ts";
import { finding, failed } from "./_evidence.ts";

const item = (key: string) => ({
  ...finding,
  key,
  basis: "quoted",
  current: failed,
  base: failed,
  reopened: [],
});
const entry = item("1-self-1");
const round = (n: number, target = entry) => ({
  round: n,
  issue_digest: "d",
  required: [target],
});
const blocked = {
  ...round(3),
  pending: [{ key: "order" }],
  evidence: [{ key: entry.key, depends_on: ["order"] }],
};
const stop = (reviews: ReturnType<typeof round>[], sent: number[] = []) =>
  convergenceStop(
    ".",
    {
      reviews,
      repairs: sent.map((review_round) => ({ review_round, changed: true })),
    },
    reviews.at(-1)!,
  );
test("only delivered rounds count through an interruption until resolution", () => {
  const reviews = [round(1), round(2), blocked, round(4)];
  assert.equal(stop(reviews), null);
  assert.equal(stop(reviews, [1, 3]), null);
  assert.equal(stop(reviews, [1, 1]), null);
  const afterTwo = stop(reviews, [1, 2]);
  assert.ok(afterTwo?.kind === "stop" && afterTwo.reason === "not-converging");
  assert.equal(
    stop([round(1), round(2), { ...round(3), required: [] }, round(4)], [1, 2]),
    null,
  );
});
test("eligibility counts once at the original round after verification or dependency resolution", () => {
  for (const gate of [{ unverified: true }, { depends_on: ["order"] }]) {
    const target = item("3-self-1");
    const third = {
      ...round(3, target),
      pending: [{ key: "order" }],
      evidence: [{ key: target.key, ...gate }],
    };
    const reviews = [round(1), round(2, item("2")), third];
    assert.equal(stop(reviews), null);
    const fourth = {
      ...round(4, target),
      required: [{ ...target, reopened: [{ side: "launch" }] }],
    };
    const result = convergenceStop(
      ".",
      { reviews: [...reviews, fourth] },
      fourth,
    );
    assert.ok(
      result?.kind === "stop" &&
        result.reason === "not-settling" &&
        result.detail.includes("round 3 (3-self-1)"),
    );
  }
});
test("a restored text does not restore old decisions or counts", () => {
  const first = {
    ...round(1),
    pending: [{ key: "p" }],
    decisions: [
      { key: "p", judgment: "require", reason: "confirmed" },
      { key: entry.key, judgment: "waive", reason: "no" },
    ],
  };
  const other = { ...round(3), issue_digest: "other" };
  assert.deepEqual(waiversOf([first, other], "d"), []);
  assert.deepEqual(confirmationsOf([first, other], "d"), []);
  assert.equal(
    stop([round(1), round(2, item("b")), other, round(4, item("c"))]),
    null,
  );
  assert.deepEqual(
    confirmationsOf(
      [first, { ...round(2), decisions: [{ key: "p", judgment: "waive" }] }],
      "d",
    ),
    [],
  );
});
test("confirmations respect inherited waivers in rounds without decisions", () => {
  const pending = [{ key: "p" }];
  const first = {
    ...round(1),
    pending,
    decisions: [{ key: "p", judgment: "require", reason: "confirmed" }],
  };
  const inherited = {
    ...round(3),
    evidence: [{ key: "p", inherited: { round: 2 } }],
  };
  assert.deepEqual(confirmationsOf([round(1), round(2)], "d"), []);
  assert.deepEqual(
    confirmationsOf([first, round(2)], "d").map((ref) => ref.key),
    ["p"],
  );
  assert.deepEqual(confirmationsOf([first, round(2), inherited], "d"), []);
});
test("legacy refreshed measurements become watches", () => {
  const record = {
    round: 2,
    issue_digest: "d",
    required: [],
    refreshed: [
      {
        key: "p",
        side: "self",
        finding,
        check: { current: { verdict: "passes" } },
      },
    ],
  };
  assert.deepEqual(
    tracked(record, "d").map((t) => t.key),
    ["p"],
  );
});

test("count delivered attempts through every sequence of blocked, interrupted, resolved and delivered rounds", () => {
  for (let mask = 0; mask < 256; mask++) {
    const reviews: ReturnType<typeof round>[] = [];
    const sent: number[] = [];
    let unresolved = 0;
    for (let i = 1; i <= 4; i++) {
      const state = (mask >> (2 * (i - 1))) & 3;
      if (state === 0) unresolved = 0;
      if (state === 3) {
        sent.push(i);
        unresolved++;
      }
      reviews.push(
        state === 0
          ? { ...round(i), required: [] }
          : state === 1
            ? { ...blocked, round: i }
            : round(i),
      );
    }
    const result = stop([...reviews, round(5)], sent);
    assert.equal(
      result?.kind === "stop" && result.reason === "not-converging",
      unresolved >= 2,
      String(mask),
    );
  }
});
test("merging and separating does not move a test to the round of a different non-test or waived key", () => {
  const b = item("2-self-1");
  const c = item("3-self-1");
  for (const waive of [false, true]) {
    const one = {
      ...round(1),
      required: [
        { ...entry, proof: { ...finding.proof, kind: "none" } },
        item("other"),
      ],
    };
    const two = {
      ...round(2),
      required: [one.required[0], b],
      evidence: [
        { key: b.key, identity: entry.key },
        { key: entry.key, identity: entry.key },
      ],
    };
    const three = {
      ...round(3),
      required: [one.required[0], b, c],
      decisions: waive ? [{ key: entry.key, judgment: "waive" }] : [],
    };
    const result = convergenceStop(".", { reviews: [one, two, three] }, three);
    assert.ok(
      result?.kind === "stop" && result.detail.includes("round 2 (2-self-1)"),
    );
  }
});
test("a failing optional test stays in the next assessment even when coverage is unchanged", () => {
  const record = {
    round: 1,
    issue_digest: "d",
    required: [],
    self: {
      findings: [finding],
      treatments: [{ current: { ...failed, coverage: ["queue.ts:1"] } }],
    },
  };
  assert.deepEqual(
    tracked(record, "d").map((t) => [
      t.key,
      t.origin,
      "passed" in t && t.passed,
    ]),
    [["1-self-1", "watch", false]],
  );
});
