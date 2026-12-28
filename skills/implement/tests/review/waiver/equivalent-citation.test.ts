import {
  assessment,
  application,
  finding,
  missing,
  waived,
} from "../_evidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("the same verified requirement survives a different valid citation", () => {
  const lines = ["read(null) => 2", finding.quote];
  const assess = (quote: string) =>
    assessment(
      { ...finding, quote },
      missing.self.treatments[0],
      { quote: lines[0] },
      lines,
    );
  const first = assess(finding.quote);
  const next = assess(lines[0]);
  assert.equal(first.specification, lines[0]);
  assert.equal(next.specification, lines[0]);
  assert.deepEqual(
    application(
      waived(first),
      next,
      true,
      "Same resolved requirement and observation",
    ).inherited,
    { round: 1, key: "1-self-1" },
  );
});
