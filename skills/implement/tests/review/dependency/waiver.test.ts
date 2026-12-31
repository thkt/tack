import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { effective } from "../../../scripts/review/findings.ts";
import {
  assertSucceeded,
  decideFinding,
  DOC,
  fakeReviewer,
  FINDING,
  lastReview,
  proofImplemented,
  QUOTED,
  reviewOut,
  shaped,
  useLaunchFixture,
} from "../../fixtures/launcher.ts";
useLaunchFixture();
test("a required finding still waits for its pending dependency after its conflicting duplicate is waived", () => {
  const f = proofImplemented();
  const item = { ...FINDING, ...QUOTED, condition: "read(null)" };
  const claim = (expected: string) => ({
    ...item,
    action: "return " + expected,
    evidence: { ...DOC, occurrence: "queue.ts", expected },
  });
  const open = {
    ...item,
    condition: "read(1)",
    evidence: { ...DOC, occurrence: "input" },
  };
  fakeReviewer(f, {
    independent: { reply: shaped("review", [claim("2"), claim("3"), open]) },
  });
  const vote = { depends_on: ["1-independent-3"] };
  const evaluations = vote;
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({ initial: evaluations }),
  );
  assert.equal(reviewOut(f).verdict, "rejected");
  assert.deepEqual(
    effective(lastReview(f)).pending.map((entry) => entry.key),
    ["1-independent-1", "1-independent-2", "1-independent-3"],
  );
  assertSucceeded(
    decideFinding(f, "1-independent-2", "waive", "only 2 is agreed"),
  );
  const decided = assertSucceeded(
    decideFinding(f, "1-independent-1", "require", "only 2 is agreed"),
  );
  const active = effective(lastReview(f));
  assert.deepEqual(
    active.required.map((entry) => entry.key),
    ["1-independent-1"],
  );
  assert.deepEqual(
    active.pending.map((entry) => entry.key),
    ["1-independent-3"],
  );
  assert.deepEqual(active.repairable, []);
  assert.equal(decided.reason, "review-pending");
});
