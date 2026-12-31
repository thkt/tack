import test from "node:test";
import assert from "node:assert/strict";
import { checkStage } from "../../../scripts/review/evidence.ts";
import {
  finding,
  missing,
  initialPanel,
  required,
} from "../fixtures/evidence.ts";
test("a carried regression is not a human confirmation of an uncited agreement", () => {
  const report = {
    key: "1-independent-1",
    origin: "required" as const,
    side: "independent" as const,
    finding: { ...finding, quote: "" },
    check: {
      ...missing.self.treatments[0],
      quote_valid: false,
      treatment: "fails-on-both" as const,
    },
  };
  const {
    stages: [stage],
    context,
  } = initialPanel([report], [required]);
  for (const confirmations of [[], [{ key: "other", round: 1 }]])
    assert.throws(
      () => checkStage(stage, context, [], [], confirmations),
      /missing agreement quote/,
    );
  checkStage(stage, context, [], [], [{ key: report.key, round: 1 }]);
});
