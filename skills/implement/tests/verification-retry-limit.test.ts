import test from "node:test";
import { rechecked } from "./_verification-replies.ts";
import assert from "node:assert/strict";
import {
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
  const draft = (id: string, expected: string) => ({
    reply: {
      session_id: id,
      result: JSON.stringify({ expected, findings: [] }),
    },
  });
  const compare = (id: string, findings: unknown[]) => ({
    reply: {
      session_id: id,
      result: JSON.stringify({ reason: "boundary", findings }),
    },
  });
  const files = {
    "boundary.test.ts": sampleTest("valid"),
    "product.ts": "unexpected",
  };
  fakeRounds(f, {
    verify: [
      { files, ...draft("v", "incomplete") },
      draft("v2", "complete"),
      { files, ...draft("v3", "incomplete") },
      draft("v4", "complete"),
    ],
    compare: [
      compare("c", [summary]),
      rechecked("c2"),
      compare("c3", [summary]),
      rechecked("c4"),
    ],
    implement: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertStopped(
    run(f, (plan.next as { args: string[] }).args),
    "verification-non-test",
  );
  assertSucceeded(run(f, ["resume", worktreeOf(f)]));
  assert.ok(
    roundCalls(f).filter((x) => x.role === "verify").length === 2,
    "the same discrepancy received another correction",
  );
});
