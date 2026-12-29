import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../../scripts/review/history.ts";
import { effective, sealPanel } from "../../scripts/review/decisions.ts";
import { dependencyHistory } from "./dependency/fixture.ts";
import { missing, required } from "./fixtures/evidence.ts";

test("a pending finding cannot lose its assessment or be replaced by other evidence", () => {
  const { add, fresh, history } = dependencyHistory();
  add([fresh("1-self-1")], [{}]);
  const { panel_seal: _, ...record } = history[0];
  assert.equal(recordProblem(".", { reviews: history }), null);
  for (const evidence of [[], [{ key: "1-self-2", priority: "optional" }]]) {
    const changed = { ...record, evidence };
    const review = { ...changed, panel_seal: sealPanel(".", {}, changed) };
    assert.equal(
      recordProblem(".", { reviews: [review] })?.reason,
      "review-inconsistent",
    );
  }
});

test("an unsealed review cannot authorize acceptance with or without structured findings", () => {
  const { pending: _, evidence: _e, ...damaged } = missing;
  assert.equal(
    recordProblem(".", { reviews: [damaged] })?.reason,
    "review-inconsistent",
  );
  const { evidence: _claim, ...oldFinding } = damaged.self.findings[0];
  const legacy = {
    ...damaged,
    self: { ...damaged.self, findings: [oldFinding] },
  };
  assert.equal(
    recordProblem(".", { reviews: [legacy] })?.reason,
    "review-inconsistent",
  );
});

test("replay rejects altered results and unrelated evidence even with a fresh panel seal", () => {
  const { add, fresh, history } = dependencyHistory();
  const key = "1-self-1";
  add([fresh(key)], [required]);
  const { panel_seal: _, ...original } = history[0];
  const stored = JSON.parse(JSON.stringify({ reviews: history }));
  assert.equal(recordProblem(".", stored), null);
  for (const review of [history[0], stored.reviews[0]]) {
    assert.equal(review.verdict, "rejected");
    assert.deepEqual(
      effective(review).repairable.map((item) => item.key),
      [key],
    );
  }
  const pass = { valid: true, current: "passes" };
  for (const change of [
    { required: [] },
    { verdict: "accepted" },
    { evidence: [] },
    { pending: [{ key }] },
    { evidence: [{ key, confirmed: [pass, pass] }] },
    { dependency_links: [{ key: "other", identity: key }] },
  ]) {
    const record = { ...original, ...change };
    const saved = { ...record, panel_seal: sealPanel(".", {}, record) };
    assert.equal(
      recordProblem(".", { reviews: [saved] })?.reason,
      "review-inconsistent",
      JSON.stringify(change),
    );
  }
});
