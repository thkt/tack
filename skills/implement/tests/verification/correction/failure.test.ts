import { draft, comparisonWithReason } from "../_replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  startIssue,
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  assertStopped,
  run,
  worktreeOf,
  useLaunchFixture,
} from "../../fixtures/_launch-fixture.ts";
useLaunchFixture();
test("a failed correction retains the unresolved pre-test decision", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const question = {
    kind: "question",
    clause: "V1",
    example: "save or reject require",
    reason: "both interpretations remain",
    remaining: "ask the user",
  };
  fakeRounds(f, {
    verify: [{ reply: draft("v", "", [question]) }, { exit: 1 }, { exit: 2 }],
    compare: [comparisonWithReason("c", "V1 is undecided", [question])],
  });
  for (const [index, result] of [
    startIssue(f),
    run(f, ["resume", worktreeOf(f)]),
  ].entries()) {
    const stop = assertStopped(result, "verification-technical", "resume");
    assert.match(String(stop.detail), /save or reject require/);
    const attempt = JSON.parse(String(stop.detail)).attempt;
    assert.equal(attempt.code, index + 1);
    assert.equal(attempt.count, index + 1);
  }
});
