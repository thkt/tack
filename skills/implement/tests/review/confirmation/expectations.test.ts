import test from "node:test";
import assert from "node:assert/strict";
import {
  checkVotes,
  consensus,
  tokenFor,
} from "../../../scripts/review/evidence.ts";
import { finding, missing, required } from "../fixtures/evidence.ts";
import { answer } from "../fixtures/panel.ts";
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
  assert.equal(consensus(stage)[0].priority, "pending");
  const other = votes.independent[0];
  other.expected = "2";
  assert.equal(consensus(stage)[0].priority, "pending");
  other.quote = lines[1];
  other.verification = "Different account of the same execution";

  assert.equal(consensus(stage)[0].priority, "required");
});
