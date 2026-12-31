import test from "node:test";
import assert from "node:assert/strict";
import { classify, checkStage } from "../../../../scripts/review/evidence.ts";
import {
  finding,
  initialPanel,
  missing,
  required,
} from "../../fixtures/evidence.ts";

test("an unresolved original or duplicate blocks only its group", () => {
  const cases = [finding, finding, { ...finding, condition: "lock()" }].map(
    (item, i) => ({
      side: "independent" as const,
      key: "1-independent-" + (i + 1),
      origin: "new" as const,
      finding: item,
      check: missing.self.treatments[0],
    }),
  );
  for (const [original, duplicate, priority] of [
    [{}, {}, "pending"],
    [{}, required, "pending"],
    [required, {}, "pending"],
    [required, required, "required"],
  ] as const) {
    const {
      stages: [stage],
      context,
      lines,
    } = initialPanel(cases, [
      original,
      { ...duplicate, duplicate: cases[0].key },
      required,
    ]);
    checkStage(stage, context, lines, []);
    assert.deepEqual(
      classify(stage).map((v) => v.priority),
      [priority, priority, "required"],
    );
  }
});
