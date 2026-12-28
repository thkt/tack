import {
  finding,
  missing,
  waived,
  assessment,
  application,
} from "../_evidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
test("a production occurrence counter can overturn a mock-only waiver", () => {
  const assess = (n: number) =>
    assessment(
      finding,
      missing.self.treatments[0],
      {},
      [],
      "productionCallsWithNull() => " + n + " calls to read(null)",
    );
  const history = waived(assess(0));
  assert.equal(
    application(history, assess(5), false, "Production counter rose to five")
      .inherited,
    undefined,
  );
});
