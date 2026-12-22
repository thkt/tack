import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../scripts/review-history.ts";
import { missing } from "./_evidence.ts";

test("a missing assessment cannot erase a reported pending finding", () => {
  assert.equal(
    recordProblem(".", { reviews: [missing] })?.reason,
    "review-inconsistent",
  );
  const evidence = [
    { key: "1-self-1", priority: "optional" },
    { key: "1-self-2", priority: "optional" },
  ];
  assert.equal(
    recordProblem(".", { reviews: [{ ...missing, evidence }] })?.reason,
    "review-inconsistent",
  );
});

test("losing both new arrays cannot turn structured findings into an accepted legacy review", () => {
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
  assert.equal(recordProblem(".", { reviews: [legacy] }), null);
});
