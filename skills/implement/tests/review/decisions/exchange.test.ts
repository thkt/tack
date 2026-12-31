import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  useLaunchFixture,
  proofImplemented,
  fakeReviewer,
  shaped,
  FINDING,
  NEGATIVE_INPUT,
  testProof,
  reviewOut,
  lastReview,
  assertStopped,
  runLaunch,
} from "../../fixtures/launcher.ts";
useLaunchFixture();
test("an unresolved requirement after verification returns to the user", () => {
  const f = proofImplemented();
  const initial = testProof(
    "mock.test.ts",
    'test("mock", () => expect(1).toBe(1));',
  );
  const correction = testProof(
    "negative.test.ts",
    'test("double", () => expect(double(-1)).toBe(-2));',
  );
  fakeReviewer(f, {
    independent: {
      reply: shaped("review", [
        { ...FINDING, ...NEGATIVE_INPUT, quote: "", proof: initial },
      ]),
    },
  });
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({
      initial: { judgment: "invalid-proof", missing: ["proof"], correction },
      verification: {
        judgment: "human-decision",
        missing: ["applicability"],
        question: "Is this regression intended?",
      },
    }),
  );
  reviewOut(f);
  const stages = (
    lastReview(f).panel as import("../../../scripts/review/findings.ts").Panel
  ).stages;
  assert.equal(stages[1].evaluations[0].judgment, "human-decision");
  assert.deepEqual(
    stages.map((s) => s.phase),
    ["initial", "verification"],
  );
  assertStopped(runLaunch(f), "review-pending");
});
