import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  useLaunchFixture,
  proofImplemented,
  fakeReviewer,
  CLEAN,
  shaped,
  FINDING,
  NEGATIVE_INPUT,
  testProof,
  reviewOut,
  lastReview,
  assertStopped,
  runLaunch,
} from "../fixtures/_launch-fixture.ts";
useLaunchFixture();
test("disagreement after verification blocks without another exchange", () => {
  const f = proofImplemented();
  const initial = testProof(
    "mock.test.ts",
    'test("mock", () => expect(1).toBe(1));',
  );
  const proposal = (path: string, n: number) => ({
    priority: "pending",
    support: "none",
    valid: false,
    missing: ["proof"],
    question: "Which check?",
    correction: testProof(
      path,
      `test("double", () => expect(double(${n})).toBe(${2 * n}));`,
    ),
  });
  const b = proposal("negative.test.ts", -1);
  fakeReviewer(f, {
    ...CLEAN,
    self: {
      reply: shaped("self", [
        { ...FINDING, ...NEGATIVE_INPUT, quote: "", proof: initial },
      ]),
    },
  });
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({
      initial: { self: b, independent: b },
      verification: {
        independent: {
          priority: "pending",
          support: "none",
          missing: ["applicability"],
          question: "Is this regression intended?",
        },
      },
    }),
  );
  reviewOut(f);
  const stages = (
    lastReview(f).panel as import("../../scripts/review/decisions.ts").Panel
  ).stages;
  const verified = stages.findIndex((s) => s.phase === "verification");
  assert.ok(verified >= 0);
  assert.notEqual(
    stages[verified].votes.self[0].priority,
    stages[verified].votes.independent[0].priority,
  );
  assert.deepEqual(
    stages.map((s) => s.phase),
    ["initial", "verification"],
  );
  assertStopped(runLaunch(f), "review-pending");
});
