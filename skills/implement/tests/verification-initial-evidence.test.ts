import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeRounds,
  implementAt,
  prepareVerification,
  worktreeOf,
  launchRecord,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("a malformed sibling finding does not erase an initial pre-test question", () => {
  const f = fixture();
  const q = {
    kind: "question",
    clause: "V1",
    example: "save or reject require",
    reason: "two readings remain",
    remaining: "ask the user",
  };
  prepareVerification(f);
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
  const result = implementAt(f);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /save or reject require/);
  assert.match(
    JSON.stringify(launchRecord(worktreeOf(f)).verification),
    /save or reject require/,
  );
});
