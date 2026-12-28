import { pendingVerification } from "../../../scripts/verification/verify.ts";
import { comparisonWithReason } from "../_replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  assertStopped,
  launchRecord,
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  CLEAN_RUN,
  run,
  roundCalls,
  useLaunchFixture,
  startIssue,
  worktreeOf,
} from "../../fixtures/_launch-fixture.ts";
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
    ...CLEAN_RUN,
    compare: [
      comparisonWithReason("bad", "", [q]),
      comparisonWithReason("retry", "checked the known case", []),
    ],
  });
  assertStopped(startIssue(f), "verification-conflict", "ask");
  const root = worktreeOf(f);
  const retry = assertStopped(
    run(f, ["resume", root]),
    "verification-technical",
    "resume",
  );
  assert.match(String(retry.detail), /save or reject require/);
  const verification = launchRecord(root).verification as {
    stop: { reason: string; detail: string };
  };
  assert.equal(verification.stop.reason, "verification-technical");
  assert.match(verification.stop.detail, /save or reject require/);
  assert.ok(pendingVerification(launchRecord(root)));
  const roles = roundCalls(f).map((call) => call.role);
  assert.equal(roles.filter((role) => role === "compare").length, 2);
  assert.ok(
    !roles.some((role) => ["self", "independent", "continue"].includes(role)),
  );
});
