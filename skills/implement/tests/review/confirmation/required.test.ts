import test from "node:test";
import assert from "node:assert/strict";
import { checkVotes, tokenFor } from "../../../scripts/review/evidence.ts";
import { finding, missing } from "../fixtures/evidence.ts";
import { answer } from "../fixtures/panel.ts";
test("a carried regression is not a human confirmation of an uncited agreement", () => {
  const report = {
    key: "1-self-1",
    origin: "required" as const,
    side: "self" as const,
    finding: { ...finding, quote: "" },
    check: {
      ...missing.self.treatments[0],
      quote_valid: false,
      treatment: "fails-on-both" as const,
    },
  };
  const vote = answer(
    { ...report, token: tokenFor("d", "initial", report) },
    { priority: "required", support: "agreement", missing: [], question: "" },
  );
  const stage = {
    phase: "initial" as const,
    cases: [report],
    votes: { self: [vote], independent: [vote] },
  };
  for (const confirmations of [[], [{ key: "other", round: 1 }]])
    assert.throws(
      () => checkVotes(stage, "d", [], [], confirmations),
      /missing agreement quote/,
    );
  checkVotes(stage, "d", [], [], [{ key: report.key, round: 1 }]);
});
