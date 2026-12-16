import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  assertSucceeded,
  run,
  roundCalls,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("a successful retry cannot silently discard unresolved evidence from the first comparison", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const q = {
    kind: "question",
    clause: "V1",
    example: "save or reject require",
    reason: "two readings remain",
    remaining: "ask the user",
  };
  const cmp = (session_id: string, reason: string, findings: unknown[]) => ({
    reply: { session_id, result: JSON.stringify({ reason, findings }) },
  });
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    implement: [IMPLEMENTED],
    compare: [cmp("bad", "", [q]), cmp("retry", "checked the known case", [])],
  });
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  assert.notEqual(run(f, (plan.next as { args: string[] }).args).status, 0);
  run(f, ["resume", worktreeOf(f)]);
  assert.equal(
    roundCalls(f).some((x) => x.role === "implement"),
    false,
  );
});
