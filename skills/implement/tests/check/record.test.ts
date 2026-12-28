import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../../scripts/review/history.ts";

for (const check_required of [false, true]) {
  for (const prior of [false, true]) {
    const problem = (last: Record<string, unknown>) =>
      recordProblem(".", {
        check_required,
        checks: [
          ...(prior ? [{ outcome: "failed", exit_code: 1 }] : []),
          { action: "implement", tree: "abc", outcome: "passed", ...last },
        ],
      });
    for (const last of [{ exit_code: null }, {}, { exit_code: "0" }]) {
      test(`a pass requires numeric zero: ${JSON.stringify(last)}, required=${check_required}, prior failure=${prior}`, () => {
        assert.equal(problem({ exit_code: 0 }), null);
        assert.equal(problem(last)?.reason, "check-unverified");
      });
    }
  }
}
