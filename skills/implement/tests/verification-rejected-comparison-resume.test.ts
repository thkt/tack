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
  assertStopped,
  run,
  worktreeOf,
  roundCalls,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("a question from a rejected comparison must be assessed before integration", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const question = {
    kind: "question",
    clause: "V1",
    example: "save versus reject require",
    reason: "both readings remain",
    remaining: "ask the user",
  };
  const compare = (session_id: string, reason: string, findings: unknown[]) => ({
    reply: { session_id, result: JSON.stringify({ reason, findings }) },
  });
  fakeRounds(f, {
    compare: [compare("c1", "", [question]), compare("c2", "known case matches", [])],
    implement: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
  });
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  assertStopped(run(f, (plan.next as { args: string[] }).args), "verification-conflict");
  run(f, ["resume", worktreeOf(f)]);
  assert.equal(
    roundCalls(f).some((x) => x.role === "implement"),
    false,
    "accepted without reconsidering the previously reported question",
  );
});
