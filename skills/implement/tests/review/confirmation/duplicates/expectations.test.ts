import { effective } from "../../../../scripts/review/decisions.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "../../fixtures/panel.ts";
import { finding, required } from "../../fixtures/evidence.ts";
import {
  tokenFor,
  checkVotes,
  consensus,
} from "../../../../scripts/review/evidence.ts";
function duplicateStage() {
  const cases = (["self", "independent"] as const).map((side) => ({
    key: "1-" + side + "-1",
    side,
    origin: "new" as const,
    finding: {
      ...finding,
      proof: { kind: "none", content: "", path: "", rule: "" },
      quote: "",
    },
    check: {
      treatment: "unproven" as const,
      quote_valid: false,
      current: null,
      base: null,
    },
  }));
  const votes = cases.map((c, i) =>
    answer(
      { ...c, token: tokenFor("d", "initial", c) },
      {
        ...required,
        quote: "read(null) => " + (i + 2),
        expected: String(i + 2),
        duplicate: i ? cases[0].key : "",
      },
    ),
  );
  const stage = {
    phase: "initial" as const,
    cases,
    votes: { self: votes, independent: votes },
  };
  return { stage, votes };
}

test("pending duplicates ask the actual question without inventing disagreement over paraphrases", () => {
  const { stage, votes } = duplicateStage();
  for (const [i, vote] of votes.entries())
    Object.assign(vote, {
      judgment: "human-decision",

      quote: "",
      expected: i ? "Retain the order" : "Keep the original order",
      question: "Which order applies?",
    });
  checkVotes(stage, "d", [], []);
  const questions = () => consensus(stage).map((v) => v.question);
  assert.deepEqual(questions(), [
    "Which order applies?",
    "Which order applies?",
  ]);
  stage.votes.independent = structuredClone(votes);
  stage.votes.independent[1].duplicate = "";
  const disputed = consensus(stage);
  assert.deepEqual(
    disputed.map((item) => item.possible_duplicates),
    [["1-independent-1"], ["1-self-1"]],
  );
  assert.deepEqual(questions(), [
    "Which order applies?",
    "Which order applies?",
  ]);
});

test("confirmed duplicates cannot prescribe incompatible results", () => {
  const { stage, votes } = duplicateStage();
  checkVotes(
    stage,
    "d",
    votes.map((v) => v.quote),
    [],
  );
  assert.deepEqual(
    consensus(stage).map((v) => v.priority),
    ["pending", "pending"],
  );
  votes[1].quote = votes[0].quote;
  assert.equal(consensus(stage)[0].priority, "pending");
  votes[1].expected = votes[0].expected;

  assert.deepEqual(
    consensus(stage).map((v) => v.priority),
    ["required", "required"],
  );
});

test("requiring the same repair covers both citations without sharing a waiver", () => {
  const { stage, votes } = duplicateStage();
  votes[1].expected = votes[0].expected;
  assert.deepEqual(
    consensus(stage).map(({ priority, specification }) => [
      priority,
      specification,
    ]),
    votes.map((v) => ["required", v.quote]),
  );
  const pending = stage.cases.map(({ key }) => ({ key }));
  const decision = (judgment: string) =>
    effective({
      pending,
      evidence: consensus(stage),
      decisions: [{ key: pending[0].key, judgment, reason: "same outcome" }],
    });
  assert.deepEqual(decision("require").repairable, pending);
  assert.deepEqual(decision("waive").pending, pending.slice(1));
  votes[1].expected = "3";
  assert.deepEqual(decision("require").pending, pending.slice(1));
});
