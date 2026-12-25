import { draft, comparisonWithReason } from "./_verification-replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  worktreeOf,
  launchRecord,
  fakeRounds,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  implementAt,
  prepareVerification,
  roundCalls,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("coverage-only correction cannot discard the existing independent case", () => {
  const f = fixture();
  const boundary = (id: string, name: string) => ({
    files: {
      "boundary.test.ts": `import test from 'node:test'; import assert from 'node:assert/strict'; test('${name}',()=>assert.equal(${name},${name}));`,
    },
    reply: draft(id, "both boundaries"),
  });
  const coverage = {
    kind: "coverage",
    clause: "both boundaries",
    example: "zero checked but ten missing",
    reason: "zero is valid",
    remaining: "add ten",
    paths: ["boundary.test.ts"],
  };
  prepareVerification(f);
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    implement: [IMPLEMENTED],
    verify: [boundary("v", "0"), boundary("v2", "10")],
    compare: [
      comparisonWithReason("c", "boundary checks", [coverage]),
      comparisonWithReason("c2", "boundary checks"),
    ],
  });
  implementAt(f);
  const verification = launchRecord(worktreeOf(f)).verification as {
    stop: { reason: string; detail: string };
    patch?: string;
  };
  assert.equal(verification.stop.reason, "verification-failed");
  assert.match(verification.stop.detail, /append independent cases/);
  assert.ok(!verification.patch);
  assert.ok(
    !roundCalls(f).some((call) =>
      ["self", "independent", "continue"].includes(call.role),
    ),
  );
});
