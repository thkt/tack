import test from "node:test";
import assert from "node:assert/strict";
import {
  consensus,
  checkVotes,
  tokenFor,
  type Vote,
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
  cases.push({
    ...cases[0],
    key: "lock",
    finding: { ...finding, condition: "lock()" },
  });
  const vote = (index: number, choice: Partial<Vote> = {}) => {
    const report = cases[index];
    return answer(
      { ...report, token: tokenFor("ctx", "initial", report) },
      choice,
    );
  };
  const lock = vote(2, required);
  for (const choice of [{}, required]) {
    const duplicate = vote(1, { ...choice, duplicate: cases[0].key });
    const stage = {
      phase: "initial" as const,
      cases,
      votes: {
        self: [vote(0), duplicate, lock],
        independent: [vote(0, required), duplicate, lock],
      },
    };
    checkVotes(stage, "ctx", [finding.quote], []);
    assert.deepEqual(
      consensus(stage).map((v) => v.priority),
      ["pending", "pending", "required"],
    );
  }
});
