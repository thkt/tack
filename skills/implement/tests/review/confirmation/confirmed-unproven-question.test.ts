import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { effective } from "../../../scripts/review/decisions.ts";
import {
  assertSucceeded,
  CLEAN,
  decideFinding,
  fakeReviewer,
  FINDING,
  judging,
  lastReview,
  proofImplemented,
  QUOTED,
  reviewOut,
  shaped,
  useLaunchFixture,
} from "../../fixtures/_launch-fixture.ts";
useLaunchFixture();
test("a confirmed question whose first assessment lacked valid evidence is not asked again once both reviewers validate it", () => {
  const f = proofImplemented();
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("self", [{ ...FINDING, ...QUOTED }]) },
  });
  const pending = {
    priority: "pending",
    support: "none",
    missing: ["expected result"],
    question: "Is this covered?",
  };
  const answers = (vote: object) =>
    writeFileSync(
      join(f.logs, "assessment.json"),
      JSON.stringify({ initial: { self: vote, independent: vote } }),
    );
  answers({ ...pending, valid: false });
  reviewOut(f);
  assert.deepEqual(
    effective(lastReview(f)).pending.map((entry) => entry.question),
    [pending.question],
  );
  assertSucceeded(
    decideFinding(f, "1-self-1", "require", "README.md must name the gate"),
  );
  const open = { "1-self-1": "open" };
  fakeReviewer(f, {
    self: { reply: judging("self2", open) },
    independent: { reply: judging("ind2", open) },
  });
  answers({ ...pending, valid: true, question_answered: true });
  reviewOut(f);
  const active = effective(lastReview(f));
  assert.deepEqual(active.pending, []);
  assert.deepEqual(
    active.repairable.map((entry) => entry.key),
    ["1-self-1"],
  );
});
