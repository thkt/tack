import { sealPanel } from "../../../scripts/review/decisions.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../../../scripts/review/history.ts";
import { finding } from "../fixtures/evidence.ts";
import { dependencyHistory } from "../dependency/fixture.ts";
test("the pending target must describe the assessed finding", () => {
  const { add, fresh, history } = dependencyHistory();
  add([fresh("1-self-1")], [{}]);
  const { panel_seal: _, ...record } = history[0];
  const [target] = record.pending as Record<string, unknown>[];
  const check = (item: object) => {
    const changed = { ...record, pending: [item] };
    return recordProblem(".", {
      reviews: [{ ...changed, panel_seal: sealPanel(".", {}, changed) }],
    });
  };
  assert.equal(check(target), null);
  const proof = { kind: "none", path: "", content: "", rule: "" };
  const { key, side, question } = target;
  for (const changed of [
    { ...target, question: "Other?" },
    { ...target, condition: "other()" },
    { ...target, proof },
    { ...finding, key, side, question, condition: "unrelated()", proof },
  ])
    assert.equal(check(changed)?.reason, "review-inconsistent");
});
