import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../scripts/review-history.ts";
import { assess, finding, missing, failed } from "./_evidence.ts";

test("the pending target must describe the assessed finding", () => {
  const key = "1-self-1";
  const assessment = assess();
  const pending = {
    ...finding,
    key,
    side: "self",
    condition: "unrelated()",
    proof: { kind: "none", path: "", content: "", rule: "" },
    question: assessment.question,
  };
  const record = {
    ...missing,
    verdict: "rejected",
    pending: [pending],
    evidence: [{ key, ...assessment }],
  };
  const { evidence: _, ...fields } = finding;
  const target = {
    ...fields,
    key,
    side: "self",
    question: assessment.question,
    basis: "quoted",
    current: failed,
    base: failed,
    reopened: [],
  };
  const check = (change: object) =>
    recordProblem(".", {
      reviews: [{ ...record, pending: [{ ...target, ...change }] }],
    });
  assert.equal(check({}), null);
  assert.equal(
    recordProblem(".", { reviews: [record] })?.reason,
    "review-inconsistent",
  );
  for (const change of [
    { question: "Other?" },
    { condition: "other()" },
    { proof: pending.proof },
  ])
    assert.equal(check(change)?.reason, "review-inconsistent");
});
