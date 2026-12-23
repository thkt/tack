import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeRounds,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  implementAt,
  prepareVerification,
  roundCalls,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("an explicit unresolved comparison conflict cannot certify a patch", () => {
  const f = fixture();
  prepareVerification(f);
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
  implementAt(f);
  const state =
    require("./_launch-fixture.ts") as typeof import("./_launch-fixture.ts");
  const root = state.worktreeOf(f);
  const verification = state.launchRecord(root).verification as {
    stop: { reason: string; detail: string };
    patch?: string;
  };
  assert.equal(verification.stop.reason, "verification-failed");
  assert.match(verification.stop.detail, /saving or rejecting require/);
  assert.ok(!verification.patch);
  assert.ok(
    !roundCalls(f).some((call) =>
      ["self", "independent", "continue"].includes(call.role),
    ),
  );
});
