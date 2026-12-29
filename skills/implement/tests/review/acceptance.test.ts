import { treeHash } from "../../../_lib/gate_record.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runProof } from "../../scripts/proof.ts";
import { convergenceStop } from "../../scripts/review/history.ts";
import {
  commitFile,
  fakeClaude,
  fakeGh,
  fixture,
  git,
  implementAt,
  ISSUE_REPLY,
  prepare,
  SESSION_REPLY,
  SCOPE_LINE,
  assertSucceeded,
  callOf,
  CLEAN,
  fakeRepairer,
  fakeReviewer,
  FINDING,
  lastReview,
  proofImplemented,
  REPAIR_REPLY,
  repair,
  reviewOut,
  shaped,
  testProof,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

const example = (key: string, base: string, quote = "preserve locks") => ({
  key,
  quote,
  basis: "quoted",
  proof: { kind: "test" },
  base: { verdict: base },
  current: { verdict: "fails" },
});

const stop = (reviews: { required: unknown[] }[], dispatched: number[]) => {
  const repairs = dispatched.map((review_round, i) => ({
    round: i + 1,
    review_round,
    targets: reviews[review_round - 1].required.map(
      (item) => (item as { key: string }).key,
    ),
    changed: true,
  }));
  const result = convergenceStop(".", { reviews, repairs });
  return result?.kind === "stop" ? result : null;
};

const openReviews = () =>
  [1, 2, 3, 4].map((round) => ({
    round,
    issue_digest: "A",
    required: [
      {
        ...example("1-self-1", "passes"),
        reopened:
          round === 1 ? [] : [{ side: "launch", reason: "still fails" }],
      },
    ],
  }));
for (const dispatched of [[], [1], [2], [1, 2], [1, 3], [2, 3]]) {
  test(`only completed repair rounds ${JSON.stringify(dispatched)} count during one unresolved period`, () => {
    const result = stop(openReviews(), dispatched);
    if (dispatched.length < 2) return assert.equal(result, null);
    assert.equal(result?.reason, "not-converging");
    assert.ok(result?.detail.includes("1-self-1"));
  });
}
test("only repairs sent for the same continuously open finding count", () => {
  const reviews = openReviews();
  const repairs = [1, 3].map((review_round) => ({
    review_round,
    targets: ["1-self-1"],
    changed: true,
  }));
  const reason = () => convergenceStop(".", { reviews, repairs })?.reason;
  assert.equal(reason(), "not-converging");
  repairs[0].targets = ["other"];
  assert.equal(reason(), undefined);
  repairs[0].targets = ["1-self-1"];
  reviews[1].required = [];
  assert.equal(reason(), undefined);
});

for (const base of ["fails", "unrunnable"]) {
  for (const [digests, counted] of [
    ["AAAA", [1, 2, 4]],
    ["AABA", []],
    ["ABAA", []],
    ["ABAAA", [3, 4, 5]],
  ] as const) {
    test(`settling uses only the contiguous agreement for ${digests} and ${base}`, () => {
      const reviews = Array.from(digests, (issue_digest, i) => ({
        round: i + 1,
        issue_digest,
        required: ["self", "independent"].map((side) =>
          example(
            `${i + 1}-${side}-1`,
            digests === "AAAA" && i === 2 ? "passes" : base,
          ),
        ),
      }));
      const result = stop(
        reviews,
        reviews.slice(0, -1).map((row) => row.round),
      );
      if (!counted.length) return assert.equal(result, null);
      assert.equal(result?.reason, "not-settling");
      assert.ok(result?.detail.includes("preserve locks"));
      for (const { round } of reviews) {
        assert.equal(
          result?.detail.includes(`${round}-self-1`) ||
            result?.detail.includes(`${round}-independent-1`),
          counted.some((n) => n === round),
        );
      }
    });
  }
}

for (const outcome of ["passes", "fails", "unrunnable"]) {
  test(`a resolved proof is measured again after another repair (${outcome})`, async () => {
    const f = proofImplemented();
    const finding = (n: number) => ({
      ...FINDING,
      quote: "",
      condition: `double receives ${n}`,
      problem: "returns zero",
      action: "restore doubling",
      proof: testProof(
        `negative-${-n}.test.ts`,
        `test("double ${n}", () => expect({ value: double(${n}) }).toMatchObject({ value: ${2 * n} }));`,
      ),
    });
    const change = (expression: string) => {
      fakeRepairer(
        f,
        `printf '%s\\n' 'export const double = (n: number): number => ${expression};' > calc.ts\n` +
          REPAIR_REPLY,
      );
      assertSucceeded(repair(f));
    };
    fakeReviewer(f, {
      ...CLEAN,
      self: { reply: shaped("self-1", [finding(-1), finding(-2)]) },
    });
    assert.deepEqual(
      reviewOut(f).required.map((row) => row.key),
      ["1-self-1", "1-self-2"],
    );
    change("n === -2 ? 0 : n * 2");
    fakeReviewer(f, CLEAN);
    assert.deepEqual(
      reviewOut(f).required.map((row) => row.key),
      ["1-self-2"],
    );
    for (const side of ["self", "independent"] as const)
      assert.match(callOf(f, side).stdin, /1-self-1/);
    if (outcome === "unrunnable") {
      fakeRepairer(
        f,
        "mkdir negative-1.test.ts && echo occupied > negative-1.test.ts/file\nprintf '%s\\n' 'export const double = (n: number): number => n * 2;' > calc.ts\n" +
          REPAIR_REPLY,
      );
      assertSucceeded(repair(f));
    } else change(outcome === "passes" ? "n * 2" : "n === -1 ? 0 : n * 2");
    const { path, content } = finding(-1).proof;
    const measured = await runProof(worktreeOf(f), treeHash(worktreeOf(f))!, {
      kind: "test",
      path,
      content,
    });
    assert.equal(measured.verdict, outcome);
    fakeReviewer(f, CLEAN);
    const out = reviewOut(f);
    const checks = lastReview(f).rechecks as {
      key: string;
      current: { verdict: string };
    }[];
    assert.equal(
      checks.find((row) => row.key === "1-self-1")?.current.verdict,
      outcome,
    );
    if (outcome === "passes") {
      assert.equal(out.verdict, "accepted");
      for (const side of ["self", "independent"] as const)
        assert.doesNotMatch(callOf(f, side).stdin, /1-self-1/);
    } else assert.equal(out.verdict, "rejected");
  });
}

test("a matching citation and executed production line cannot turn an unrelated assertion into a required fix", () => {
  const f = proofImplemented();
  const finding = {
    ...FINDING,
    quote: SCOPE_LINE,
    condition: "a subshell publishes",
    problem: "publication escapes the gate",
    action: "stop nested publication",
    proof: testProof(
      "unrelated.test.ts",
      'test("unrelated", () => { double(2); expect(1).toBe(2); });',
    ),
  };
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self-1", [finding]) } });
  assert.deepEqual(reviewOut(f).required, []);
});

test("three independent lock regressions proceed while the direction of a reversed interval remains undecided", () => {
  const f = fixture();
  const quote = "Return the entries in the requested interval.";
  fakeGh(f, {
    ...ISSUE_REPLY,
    body: "## 範囲\n\n- " + quote + "\n- Respect read, write and delete locks.",
  });
  const source = (locked: boolean) =>
    `export const allowed = (locks: string[], operation: string) => ${locked ? "!locks.includes(operation)" : "true"};
export const interval = (start: number, end: number) => [1, 2, 3].filter(n => start <= n && n <= end);`;
  commitFile(
    f.repo,
    "package.json",
    JSON.stringify({ name: "fixture", packageManager: "bun@1.4.5" }),
  );
  commitFile(f.repo, "entries.ts", source(true));
  git(f.repo, "push", "-q", "origin", "main");
  assertSucceeded(prepare(f));
  const edit = (locked: boolean) =>
    `printf '%s\\n' '${source(locked)}' > entries.ts\n`;
  fakeClaude(f, edit(false) + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  const finding = (
    name: string,
    condition: string,
    problem: string,
    action: string,
    assertion: string,
    quote_id = 0,
  ) => ({
    location: "entries.ts:1",
    condition,
    problem,
    action,
    quote_id,
    proof: {
      kind: "test",
      path: `${name}.test.ts`,
      rule: "",
      content: `import { expect, test } from "bun:test";
import { allowed, interval } from "./entries";
test("${name}", () => ${assertion});`,
    },
  });
  const locks = ["read", "write", "delete"].map((op) =>
    finding(
      op,
      `${op} lock active`,
      `${op} succeeds`,
      `block ${op}`,
      `expect(allowed(["${op}"], "${op}")).toBe(false)`,
    ),
  );
  const reverse = {
    ...finding(
      "reverse",
      "start exceeds end",
      "empty result instead of descending entries",
      "confirm whether descending order is required",
      "expect(interval(3, 1)).toEqual([3, 2, 1])",
      1,
    ),
    location: "entries.ts:2",
  };
  fakeReviewer(f, {
    self: { reply: shaped("self-1", locks) },
    independent: { reply: shaped("ind-1", [reverse]) },
  });
  const first = reviewOut(f);
  assert.equal(first.verdict, "rejected");
  fakeRepairer(f, edit(true) + REPAIR_REPLY);
  assertSucceeded(repair(f));
  const prompt = readFileSync(join(f.logs, "repair-stdin"), "utf8");
  for (const lock of locks) assert.ok(prompt.includes(lock.condition));
  assert.doesNotMatch(prompt, /reverse\.test\.ts|start exceeds end/);
  assert.deepEqual(
    first.required
      .map((row) => {
        assert(typeof row.condition === "string");
        return row.condition;
      })
      .sort(),
    locks.map((row) => row.condition).sort(),
  );
  fakeReviewer(f, CLEAN);
  const second = reviewOut(f);
  assert.equal(second.verdict, "rejected");
  assert.deepEqual(second.required, []);
  for (const side of ["self", "independent"] as const)
    assert.match(callOf(f, side).stdin, /start exceeds end/);
});
