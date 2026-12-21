import test from "node:test";
import assert from "node:assert/strict";
import {
  checkVotes,
  consensus,
  exchangeNeeded,
  tokenFor,
} from "../scripts/evidence.ts";
import { finding, missing, required } from "./_evidence.ts";
import { answer } from "./_panel.ts";
test("conflicting agreed outcomes require an exchange even when both votes say required", () => {
  const report = {
    key: "1-self-1",
    side: "self" as const,
    origin: "new" as const,
    finding,
    check: missing.self.treatments[0],
  };
  const vote = (quote: string, expected: string) =>
    answer(
      { ...report, token: tokenFor("d", "initial", report) },
      { ...required, quote, expected },
    );
  const lines = [finding.quote, "read(null) => 2", "read(null) => 3"];
  const votes = {
    self: [vote(lines[1], "2")],
    independent: [vote(lines[2], "3")],
  };
  const stage = { phase: "initial" as const, cases: [report], votes };
  checkVotes(stage, "d", lines, []);
  assert.equal(exchangeNeeded([stage]), true);
  assert.equal(consensus(stage)[0].priority, "pending");
  const other = votes.independent[0];
  other.expected = "2";
  assert.equal(exchangeNeeded([stage]), true);
  other.quote = lines[1];
  other.verification = "Different account of the same execution";
  assert.equal(exchangeNeeded([stage]), false);
  assert.equal(consensus(stage)[0].priority, "required");
});
