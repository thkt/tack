import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "./_panel.ts";
import { finding, required } from "./_evidence.ts";
import {
  tokenFor,
  exchangeNeeded,
  checkVotes,
  consensus,
} from "../scripts/evidence.ts";
test("confirmed duplicates cannot prescribe incompatible results", () => {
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
  checkVotes(
    stage,
    "d",
    votes.map((v) => v.quote),
    [],
  );
  assert.equal(exchangeNeeded([stage]), true);
  assert.deepEqual(
    consensus(stage).map((v) => v.priority),
    ["pending", "pending"],
  );
  votes[1].quote = votes[0].quote;
  assert.equal(exchangeNeeded([stage]), true);
  votes[1].expected = votes[0].expected;
  assert.equal(exchangeNeeded([stage]), false);
  assert.deepEqual(
    consensus(stage).map((v) => v.priority),
    ["required", "required"],
  );
});
