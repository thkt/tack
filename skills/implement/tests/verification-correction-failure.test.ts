import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  assertSucceeded,
  assertStopped,
  run,
  worktreeOf,
  useLaunchFixture,
} from "./_launch-fixture.ts";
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
    verify: [
      {
        reply: {
          session_id: "v",
          result: JSON.stringify({ expected: "", findings: [question] }),
        },
      },
      { exit: 1 },
      { exit: 2 },
    ],
    compare: [
      {
        reply: {
          session_id: "c",
          result: JSON.stringify({
            reason: "V1 is undecided",
            findings: [question],
          }),
        },
      },
    ],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  for (const [index, result] of [
    run(f, (plan.next as { args: string[] }).args),
    run(f, ["resume", worktreeOf(f)]),
  ].entries()) {
    const stop = assertStopped(result, "verification-technical", "resume");
    assert.match(String(stop.detail), /save or reject require/);
    const attempt = JSON.parse(String(stop.detail)).attempt;
    assert.equal(attempt.code, index + 1);
    assert.equal(attempt.count, index + 1);
  }
});
