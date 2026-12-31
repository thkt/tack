import { replayProblem } from "../../fixtures/replay.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { sealPanel } from "../../../../scripts/review/decisions.ts";
import { dependencyHistory } from "../../dependency/fixture.ts";
import { required } from "../../fixtures/evidence.ts";

for (const priority of ["pending", "required"]) {
  test(`a ${priority} assessment cannot be relabeled optional`, () => {
    const { add, fresh, bad, history } = dependencyHistory();
    const regression = priority === "required";
    const check = regression
      ? { ...bad, base: { verdict: "passes" as const, output: "ok" } }
      : bad;
    add(
      [fresh("1-self-1", check)],
      [regression ? { ...required, judgment: "regression" } : {}],
    );
    const { panel_seal: _, ...record } = history[0];
    const [item] = record.evidence as Record<string, unknown>[];
    assert.equal(item.priority, priority);
    const validate = (evidence: unknown[]) => {
      const changed = { ...record, evidence };
      return replayProblem({
        reviews: [{ ...changed, panel_seal: sealPanel(".", {}, changed) }],
      });
    };
    assert.equal(validate([item]), null);
    const optional = { ...item, priority: "optional" };
    assert.equal(validate([optional])?.reason, "review-inconsistent");
    if (!regression)
      assert.equal(
        validate([{ ...optional, question: null }])?.reason,
        "review-inconsistent",
      );
  });
}
