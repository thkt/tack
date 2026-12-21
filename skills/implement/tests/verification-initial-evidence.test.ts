import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  assertSucceeded,
  run,
  worktreeOf,
  launchRecord,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("a malformed sibling finding does not erase an initial pre-test question", () => {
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
    verify: [
      {
        files: { "known.test.ts": "known" },
        reply: {
          session_id: "v",
          result: JSON.stringify({
            expected: "known",
            findings: [q, { kind: "technical" }],
          }),
        },
      },
    ],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  const result = run(f, (plan.next as { args: string[] }).args);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /save or reject require/);
  assert.match(
    JSON.stringify(launchRecord(worktreeOf(f)).verification),
    /save or reject require/,
  );
});
