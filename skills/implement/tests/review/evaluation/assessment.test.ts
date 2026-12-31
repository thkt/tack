import { recordProblem, reviewPlan } from "../../../scripts/review/history.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { effective } from "../../../scripts/review/findings.ts";
import {
  assertStopped,
  FINDING,
  lastReview,
  launchFile,
  NEGATIVE_INPUT,
  review,
  reviewOut,
  runLaunch,
  testProof,
  useLaunchFixture,
  worktreeOf,
  launchRecord,
} from "../../fixtures/launcher.ts";

import { scenario, panelOf, unresolved, defective } from "./fixture.ts";
useLaunchFixture();

test("independent repairs precede a pending question, followed by a fresh review", () => {
  const review = {
    round: 1,
    issue_digest: "d",
    tree: "before",
    verdict: "rejected",
    pending: [{ key: "question" }],
    required: [{ key: "fix" }],
  };
  const stored = { reviews: [review] };
  assert.equal(reviewPlan(stored, "d", "before").kind, "repair");
  assert.equal(reviewPlan(stored, "d", "after").kind, "refresh");
  const unverified = {
    ...review,
    required: [],
    pending: [...review.pending, ...review.required],
    decisions: [{ key: "fix", judgment: "require" }],
    evidence: [{ key: "fix", confirmed: [{ judgment: "invalid-proof" }] }],
  };
  assert.equal(
    reviewPlan({ reviews: [unverified] }, "d", "before").kind,
    "refresh",
  );
  const mixed = {
    ...unverified,
    required: [{ key: "independent" }],
  };
  const plan = reviewPlan({ reviews: [mixed] }, "d", "before");
  assert.equal(plan.kind, "repair");
  assert.deepEqual(plan.status.current?.repairable, [{ key: "independent" }]);
  assert.equal(
    reviewPlan({ reviews: [{ ...review, required: [] }] }, "d", "before").kind,
    "stop",
  );
});

test("a measured regression cannot be dismissed by the evaluator", () => {
  const f = scenario(
    { initial: { judgment: "optional", quote: "" } },
    {
      ...FINDING,
      ...NEGATIVE_INPUT,
      quote: "",
      proof: testProof(
        "negative.test.ts",
        'test("negative",()=>expect(double(-1)).toBe(-2));',
      ),
    },
  );
  const before = launchFile(f);
  const { detail } = assertStopped(review(f), "review-failed");
  assert.match(String(detail), /measured regression/);
  assert.equal(launchFile(f), before);
});

test("a defective proof without a correction blocks delivery without asking for a product decision", () => {
  const f = scenario({ initial: defective });
  reviewOut(f);
  const { pending, repairable } = effective(lastReview(f));
  assert.deepEqual(
    pending.map((item) => item.key),
    ["1-independent-1"],
  );
  assert.deepEqual(repairable, []);
  const stop = assertStopped(runLaunch(f), "review-pending");
  assert.deepEqual(stop.next, {
    action: "report",
    condition: "verification-incomplete",
  });
});

for (const [invalid, expected] of [
  ["failed", /claude -p exited 3/],
  ["missing", /.*missing evaluations.*1-independent-1/],
  [{ token: "old" }, /.*token mismatch.*1-independent-1/],
] as const) {
  test(
    "an incomplete assessment cannot advance " + JSON.stringify(invalid),
    () => {
      const f = scenario({ initial: invalid });
      const before = launchFile(f);
      const { detail } = assertStopped(review(f), "review-failed");
      assert.match(String(detail), expected);
      assert.equal(launchFile(f), before);
    },
  );
}

test("a missing evaluation index stops the round without losing history or publishing the temporary path", () => {
  const f = scenario({ initial: "missing-index" });
  const before = launchFile(f);
  const { detail } = assertStopped(review(f), "review-failed");
  assert.match(String(detail), /.*initial index: missing or altered evidence/);
  const path = String(detail).split("altered evidence ")[1];
  assert.equal(existsSync(join(path, "..")), false);
  assert.equal(launchFile(f), before);
  writeFileSync(join(f.logs, "assessment.json"), "{}");
  reviewOut(f);
  const saved = launchFile(f);
  assert.doesNotMatch(saved, /launch-evaluation-/);
  const worktree = worktreeOf(f);
  assert.equal(recordProblem(worktree, launchRecord(worktree)), null);
});

test("an explicit open decision goes to a human with the reviewer's question", () => {
  const f = scenario({ initial: unresolved });
  reviewOut(f);
  assert.deepEqual(
    panelOf(f).stages.map((s) => s.phase),
    ["initial"],
  );
  assert.equal(effective(lastReview(f)).pending.length, 1);
  const stop = assertStopped(runLaunch(f), "review-pending", "ask");
  assert.equal(JSON.parse(String(stop.detail)).question, unresolved.question);
});

test("a pending question blocks a dependent cycle but leaves unrelated repairs available", () => {
  const state = effective({
    pending: [{ key: "order" }],
    required: [{ key: "one" }, { key: "two" }, { key: "lock" }],
    evidence: [
      { key: "one", depends_on: ["two"] },
      { key: "two", depends_on: ["one", "order"] },
    ],
  });
  assert.deepEqual(state.repairable, [{ key: "lock" }]);
  assert.equal(state.required.length, 3);
});
