import { recordProblem } from "../../scripts/review/history.ts";
import { replayProblem, savedReviews } from "./fixtures/replay.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { sealPanel, restoreReviews } from "../../scripts/review/decisions.ts";
import { effective } from "../../scripts/review/findings.ts";
import { dependencyHistory } from "./dependency/fixture.ts";
import { missing, required } from "./fixtures/evidence.ts";

test("a pending finding cannot lose its assessment or be replaced by other evidence", () => {
  const { add, fresh, history } = dependencyHistory();
  add([fresh("1-self-1")], [{}]);
  const { panel_seal: _, ...record } = history[0];
  assert.equal(replayProblem({ reviews: history }), null);
  for (const evidence of [[], [{ key: "1-self-2", priority: "optional" }]]) {
    const changed = { ...record, evidence };
    const review = { ...changed, panel_seal: sealPanel(".", {}, changed) };
    assert.equal(
      replayProblem({ reviews: [review] })?.reason,
      "review-inconsistent",
    );
  }
});

test("an unsealed review cannot authorize acceptance with or without structured findings", () => {
  const damaged = {
    ...missing,
    verdict: "accepted",
    required: [],
    rechecks: [],
  };
  assert.equal(
    replayProblem({ reviews: [damaged] })?.reason,
    "review-inconsistent",
  );
  const { evidence: _claim, ...oldFinding } = damaged.self.findings[0];
  const legacy = {
    ...damaged,
    self: { ...damaged.self, findings: [oldFinding] },
  };
  assert.equal(
    replayProblem({ reviews: [legacy] })?.reason,
    "review-inconsistent",
  );
});

test("restore derives the repair target and rejects stored judgments", () => {
  const { add, fresh, history } = dependencyHistory();
  const key = "1-self-1";
  add([fresh(key)], [required]);
  const stored = savedReviews({ reviews: history });
  assert.equal(
    recordProblem(".", { reviews: history })?.reason,
    "review-inconsistent",
  );
  restoreReviews(stored);
  assert.equal(recordProblem(".", stored), null);
  const [review] = stored.reviews;
  assert.equal(review.verdict, "rejected");
  assert.deepEqual(
    effective(review).repairable.map((item) => item.key),
    [key],
  );
  for (const change of [
    { required: [] },
    { verdict: "accepted" },
    { evidence: [] },
    { pending: [{ key }] },
    { rechecks: [] },
    { dependency_links: [{ key: "other", identity: key }] },
  ]) {
    const damaged = savedReviews({ reviews: history });
    Object.assign(damaged.reviews[0], change);
    restoreReviews(damaged);
    assert.equal(
      recordProblem(".", damaged)?.detail,
      "Cannot reconstruct the saved review.",
      JSON.stringify(change),
    );
  }
});
