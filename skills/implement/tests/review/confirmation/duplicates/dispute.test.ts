import test from "node:test";
import assert from "node:assert/strict";
import {
  consensus,
  checkVotes,
  tokenFor,
} from "../../../../scripts/review/evidence.ts";
import { finding, missing, required } from "../../fixtures/evidence.ts";
import { answer } from "../../fixtures/panel.ts";
test("a disputed original and its agreed duplicate remain pending after assessment", () => {
  const cases = (["self", "independent"] as const).map((side) => ({
    side,
    key: "1-" + side + "-1",
    origin: "new" as const,
    finding,
    check: missing.self.treatments[0],
  }));
  const votes = cases.map((r, i) =>
    answer(
      { ...r, token: tokenFor("ctx", "initial", r) },
      i ? { duplicate: cases[0].key } : {},
    ),
  );
  const stage = {
    phase: "initial" as const,
    cases,
    votes: {
      self: votes,
      independent: [{ ...votes[0], ...required }, votes[1]],
    },
  };
  const lock = {
    ...cases[0],
    key: "lock",
    finding: { ...finding, condition: "lock()" },
  };
  cases.push(lock);
  const third = answer(
    { ...lock, token: tokenFor("ctx", "initial", lock) },
    required,
  );
  stage.votes.self.push(third);
  stage.votes.independent.push(third);
  for (const duplicate of [votes[1], { ...votes[1], ...required }]) {
    stage.votes.self[1] = duplicate;
    stage.votes.independent[1] = duplicate;
    checkVotes(stage, "ctx", [finding.quote], []);
    assert.deepEqual(
      consensus(stage).map((v) => v.priority),
      ["pending", "pending", "required"],
    );
  }
});
