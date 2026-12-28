import {
  finding,
  missing,
  waived,
  assessment,
  application,
} from "../_evidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("the same resolved specification and observation survive a different reviewer citation", () => {
  const line = "read(null) => 2";
  const assess = (quote: string) =>
    assessment(
      { ...finding, quote },
      missing.self.treatments[0],
      { quote: line },
      [line, finding.quote],
    );
  const old = assess(line);
  const next = assess(finding.quote);
  assert.equal(old.specification, line);
  assert.equal(next.specification, line);
  assert.deepEqual(
    application(
      waived(old),
      next,
      true,
      "Same resolved requirement and observation",
    ).inherited,
    { round: 1, key: "1-self-1" },
  );
});
