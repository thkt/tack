import {
  required,
  optional,
  assessment as assessReport,
  finding,
  missing,
} from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("an explicitly requested change is not a regression against the old expectation", () => {
  const item = { ...finding, quote: "read(null) => 1" };
  const check = {
    ...missing.self.treatments[0],
    base: { verdict: "passes" as const, output: "ok" },
  };
  const assess = (
    quote: string,
    line: string,
    choice: Partial<
      import("../../../scripts/review/evidence.ts").Vote
    > = optional,
  ) => assessReport({ ...item, quote }, check, choice, [line]);
  assert.equal(assess(item.quote, item.quote).priority, "optional");
  assert.equal(
    assess(finding.quote, "read(null) は 1 を返す。").priority,
    "optional",
  );
  assert.equal(
    assess(finding.quote, "read(0) => 1", {
      ...required,
      support: "regression",
    }).priority,
    "required",
  );
  assert.equal(assess(item.quote, "read(null) => 2", {}).priority, "pending");
});
