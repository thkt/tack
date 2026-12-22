import {
  assessment as assessReport,
  required,
  finding,
  failed,
  missing,
} from "./_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../scripts/review-history.ts";

test("an open recheck cannot disappear from the accepted round", () => {
  const key = "1-self-1";
  const treatment = {
    ...missing.self.treatments[0],
    base: { verdict: "passes" as const, output: "ok" },
  };
  const assessment = assessReport(finding, treatment, {
    ...required,
    support: "regression",
  });
  const { evidence: _, ...fields } = finding;
  const first = {
    ...missing,
    self: { ...missing.self, treatments: [treatment] },
    required: [
      {
        ...fields,
        key,
        side: "self",
        basis: "quoted",
        current: failed,
        base: treatment.base,
        reopened: [],
      },
    ],
    verdict: "rejected",
    evidence: [{ key, ...assessment }],
  };
  assert.equal(recordProblem(".", { reviews: [first] }), null);
  const second = {
    round: 2,
    tree: "other",
    issue_digest: "d",
    verdict: "accepted",
    required: [],
    self: missing.independent,
    independent: missing.independent,
    rechecks: [{ key, state: "open", current: failed }],
  };
  assert.equal(
    recordProblem(".", { reviews: [first, second] })?.reason,
    "review-inconsistent",
  );
});
