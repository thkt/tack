import test from "node:test";
import {
  rechecked,
  draft,
  comparisonWithReason,
} from "./_verification-replies.ts";
import assert from "node:assert/strict";
import {
  startIssue,
  fixture,
  sampleTest,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  assertSucceeded,
  assertStopped,
  run,
  roundCalls,
  worktreeOf,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("a mixed patch cannot reset the reconsideration allowance", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const summary = {
    kind: "summary",
    clause: "limit",
    example: "ten",
    reason: "omitted boundary",
    remaining: "clarify",
  };
  const files = {
    "boundary.test.ts": sampleTest("valid"),
    "product.ts": "unexpected",
  };
  fakeRounds(f, {
    verify: [
      { files, reply: draft("v", "incomplete") },
      { reply: draft("v2", "complete") },
      { files, reply: draft("v3", "incomplete") },
      { reply: draft("v4", "complete") },
    ],
    compare: [
      comparisonWithReason("c", "boundary", [summary]),
      rechecked("c2"),
      comparisonWithReason("c3", "boundary", [summary]),
      rechecked("c4"),
    ],
    implement: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
  });
  assertStopped(startIssue(f), "verification-non-test");
  assertSucceeded(run(f, ["resume", worktreeOf(f)]));
  assert.ok(
    roundCalls(f).filter((x) => x.role === "verify").length === 2,
    "the same discrepancy received another correction",
  );
});
