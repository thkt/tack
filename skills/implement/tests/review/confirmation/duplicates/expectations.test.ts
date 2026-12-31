import { effective } from "../../../../scripts/review/findings.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { emptyProof } from "../../fixtures/panel.ts";
import { finding, required, initialPanel } from "../../fixtures/evidence.ts";
import { checkStage, classify } from "../../../../scripts/review/evidence.ts";
function duplicateStage() {
  const cases = [1, 2].map((index) => ({
    key: "1-independent-" + index,
    side: "independent" as const,
    origin: "new" as const,
    finding: {
      ...finding,
      proof: emptyProof,
      quote: "",
    },
    check: {
      treatment: "unproven" as const,
      quote_valid: false,
      current: null,
      base: null,
    },
  }));
  const {
    stages: [stage],
  } = initialPanel(
    cases,
    cases.map((_, i) => ({
      ...required,
      quote: "read(null) => " + (i + 2),
      expected: String(i + 2),
      duplicate: i ? cases[0].key : "",
    })),
  );
  return { stage, evaluations: stage.evaluations };
}

test("pending duplicates ask the actual question without inventing disagreement over paraphrases", () => {
  const { stage, evaluations } = duplicateStage();
  for (const [i, evaluation] of evaluations.entries())
    Object.assign(evaluation, {
      judgment: "human-decision",
      quote: "",
      expected: i ? "Retain the order" : "Keep the original order",
      question: "Which order applies?",
    });
  checkStage(stage, "d", [], []);
  const questions = () => classify(stage).map((v) => v.question);
  assert.deepEqual(questions(), [
    "Which order applies?",
    "Which order applies?",
  ]);
});

test("confirmed duplicates cannot prescribe incompatible results", () => {
  const { stage, evaluations } = duplicateStage();
  checkStage(
    stage,
    "d",
    evaluations.map((v) => v.quote),
    [],
  );
  assert.deepEqual(
    classify(stage).map((v) => v.priority),
    ["pending", "pending"],
  );
  evaluations[1].quote = evaluations[0].quote;
  assert.equal(classify(stage)[0].priority, "pending");
  evaluations[1].expected = evaluations[0].expected;

  assert.deepEqual(
    classify(stage).map((v) => v.priority),
    ["required", "required"],
  );
});

test("requiring the same repair covers both citations without sharing a waiver", () => {
  const { stage, evaluations } = duplicateStage();
  evaluations[1].expected = evaluations[0].expected;
  assert.deepEqual(
    classify(stage).map(({ priority, specification }) => [
      priority,
      specification,
    ]),
    evaluations.map((v) => ["required", v.quote]),
  );
  const pending = stage.cases.map(({ key }) => ({ key }));
  const decision = (judgment: string) =>
    effective({
      pending,
      evidence: classify(stage),
      decisions: [{ key: pending[0].key, judgment, reason: "same outcome" }],
    });
  assert.deepEqual(decision("require").repairable, pending);
  assert.deepEqual(decision("waive").pending, pending.slice(1));
  evaluations[1].expected = "3";
  assert.deepEqual(decision("require").pending, pending.slice(1));
});
