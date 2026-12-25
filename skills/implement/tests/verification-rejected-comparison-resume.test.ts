import { comparisonWithReason } from "./_verification-replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  startIssue,
  fixture,
  launchRecord,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  IMPLEMENTED,
  CLEAN_REVIEWS,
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
  fakeRounds(f, {
    compare: [
      comparisonWithReason("c1", "", [question]),
      comparisonWithReason("c2", "known case matches", []),
    ],
    implement: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
  });
  assertStopped(startIssue(f), "verification-conflict");
  assertStopped(run(f, ["resume", worktreeOf(f)]), "verification-technical");
  const verification = launchRecord(worktreeOf(f)).verification as {
    stop: { reason: string; detail: string };
    patch?: string;
  };
  assert.equal(verification.stop.reason, "verification-technical");
  assert.match(verification.stop.detail, /save versus reject require/);
  assert.ok(!verification.patch);
  assert.equal(
    roundCalls(f).filter((call) => call.role === "compare").length,
    2,
  );
  assert.ok(
    !roundCalls(f).some((call) =>
      ["self", "independent", "continue"].includes(call.role),
    ),
  );
});
