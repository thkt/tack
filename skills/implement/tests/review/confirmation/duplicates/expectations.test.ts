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
      priority: "pending",
      valid: false,
      support: "none",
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
  const disputed = questions();
  assert.equal(disputed.length, 2);
  for (const question of disputed) assert.match(question, /same issue/);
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
