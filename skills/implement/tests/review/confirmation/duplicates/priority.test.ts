import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "../../fixtures/panel.ts";
import { finding, required, missing } from "../../fixtures/evidence.ts";
import {
  tokenFor,
  checkVotes,
  consensus,
} from "../../../../scripts/review/evidence.ts";
test("conflicting priorities for confirmed duplicates remain pending", () => {
  const cases = (["self", "independent"] as const).map((side) => ({
    key: "1-" + side + "-1",
    side,
    origin: "new" as const,
    finding,
    check: missing.self.treatments[0],
  }));
  const votes = cases.map((c, i) =>
    answer(
      { ...c, token: tokenFor("d", "initial", c) },
      i ? { duplicate: cases[0].key } : required,
    ),
  );
  const stage = {
    phase: "initial" as const,
    cases,
    votes: { self: votes, independent: structuredClone(votes) },
  };
  checkVotes(stage, "d", [finding.quote], []);
  assert.deepEqual(
    consensus(stage).map((v) => v.priority),
    ["pending", "pending"],
  );
  for (const valid of [true, false]) {
    const pair = [
      { ...votes[1], key: cases[0].key, duplicate: "", valid },
      votes[1],
    ];
    const next = {
      ...stage,
      votes: { self: pair, independent: structuredClone(pair) },
    };
    assert.deepEqual(
      consensus(next).map((v) => v.priority),
      ["pending", "pending"],
    );
  }
});
