import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../../scripts/review/history.ts";

test("a passing record requires numeric exit code zero", () => {
  const check = (last: Record<string, unknown>) =>
    recordProblem(".", { checks: [{ outcome: "passed", ...last }] });
  assert.equal(check({ exit_code: 0 }), null);
  for (const invalid of [{ exit_code: null }, {}, { exit_code: "0" }])
    assert.equal(
      check(invalid)?.reason,
      "check-unverified",
      JSON.stringify(invalid),
    );
});
