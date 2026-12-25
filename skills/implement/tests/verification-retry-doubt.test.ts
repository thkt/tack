import { comparisonWithReason } from "./_verification-replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  assertStopped,
  launchRecord,
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  run,
  roundCalls,
  useLaunchFixture,
  startIssue,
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
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    implement: [IMPLEMENTED],
    compare: [
      comparisonWithReason("bad", "", [q]),
      comparisonWithReason("retry", "checked the known case", []),
    ],
  });
  assertStopped(startIssue(f), "verification-conflict", "ask");
  const root = worktreeOf(f);
  assertStopped(run(f, ["resume", root]), "verification-technical");
  const verification = launchRecord(root).verification as {
    stop: { reason: string; detail: string };
    patch?: string;
  };
  assert.equal(verification.stop.reason, "verification-technical");
  assert.match(verification.stop.detail, /save or reject require/);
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
