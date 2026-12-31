import test from "node:test";
import assert from "node:assert/strict";
import { checkStage, classify } from "../../../scripts/review/evidence.ts";
import {
  finding,
  initialPanel,
  missing,
  required,
} from "../fixtures/evidence.ts";

test("a monitored dependency outside the batch survives reassessment even when omitted", () => {
  const prior = "1-independent-2";
  const item = {
    key: "1-independent-3",
    origin: "watch" as const,
    side: "independent" as const,
    finding,
    check: missing.self.treatments[0],
    prior_dependencies: [prior],
  };
  const check = (depends_on: string[]) => {
    const {
      stages: [stage],
      context,
      lines,
    } = initialPanel([item], [{ ...required, depends_on }]);
    checkStage(stage, context, lines, []);
    return classify(stage)[0].depends_on;
  };
  assert.throws(() => check(["1-independent-1"]), /unknown dependency/);
  assert.deepEqual(check([prior]), [prior]);
  assert.deepEqual(check([]), [prior]);
});
