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
} from "./_launch-fixture.ts";
useLaunchFixture();
test("an explicit unresolved comparison conflict cannot certify a patch", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    compare: [
      {
        reply: {
          session_id: "c",
          result: JSON.stringify({
            reason: "checked the known case",
            conflict: "saving or rejecting require remains undecided",
            findings: [],
          }),
        },
      },
    ],
    implement: [IMPLEMENTED],
  });
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  run(f, (plan.next as { args: string[] }).args);
  assert.equal(
    roundCalls(f).some((x) => x.role === "implement"),
    false,
  );
});
