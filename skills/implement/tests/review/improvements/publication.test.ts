import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  callCount,
  CLEAN,
  decideFinding,
  fakeReviewer,
  lastReview,
  reviewOut,
  runLaunch,
  shaped,
  testProof,
  useLaunchFixture,
} from "../../fixtures/launcher.ts";
import { publishable } from "../../fixtures/publish.ts";

import {
  fixed,
  broken,
  improvement,
  regression,
  pending,
  start,
  dispatch,
  settled,
} from "./fixture.ts";
useLaunchFixture();
test("pending dependency blocks one mandatory repair alongside a separate fix and improvement", () => {
  const seven = {
    ...regression,
    condition: "double(7)",
    problem: "seven returns thirteen",
    action: "restore fourteen",
    evidence: {
      occurrence: "calc.ts",
      expected: "14",
      observed: "13",
      impact: "wrong product",
    },
    proof: testProof(
      "seven.test.ts",
      'test("seven", () => expect(double(7)).toBe(14));',
    ),
  };
  const f = start(
    [],
    broken.replace(
      "return Math.abs",
      "if (n === 7) return 13; return Math.abs",
    ),
  );
  const dependency = { depends_on: ["2-self-2"] };
  const answers = join(f.logs, "assessment.json");
  writeFileSync(
    answers,
    JSON.stringify({ initial: { self: dependency, independent: dependency } }),
  );
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("self", [regression, pending, seven, improvement]) },
  });
  reviewOut(f);
  const first = dispatch(f, broken);
  assert.ok(first.includes(seven.condition));
  for (const item of [regression, pending, improvement])
    assert.ok(!first.includes(item.action));
  writeFileSync(answers, "{}");
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  assert.notEqual(lastReview(f).verdict, "accepted");
  assertStopped(runLaunch(f), "review-pending");
  assertStopped(publishable(f), "review-pending");
  assert.equal(callCount(f, "repair"), 1);
  assertSucceeded(
    decideFinding(f, "2-self-2", "waive", "only finite integers are covered"),
  );
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("fresh", [improvement]) },
  });
  reviewOut(f);
  const second = dispatch(f, fixed);
  assert.ok(second.includes(regression.condition));
  for (const item of [seven, pending, improvement])
    assert.ok(!second.includes(item.action));
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("latest", [improvement]) },
  });
  reviewOut(f);
  settled(f);
  assert.equal(callCount(f, "repair"), 2);
});
