import { sealPanel } from "../../scripts/review/decisions.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { recordProblem } from "../../scripts/review/history.ts";
import { dependencyHistory } from "./dependency/fixture.ts";
import { required } from "./fixtures/evidence.ts";

test("an active finding must retain the proof that established it", () => {
  const { add, fresh, history } = dependencyHistory();
  add([fresh("1-self-1")], [required]);
  const { panel_seal: _, ...original } = history[0];
  assert.equal(recordProblem(".", { reviews: history }), null);
  for (const change of [
    { proof: { kind: "none", path: "", content: "", rule: "" } },
    { action: "other" },
    { base: { verdict: "passes", output: "" } },
    { quote: "other" },
    { reopened: [{ side: "launch" }] },
  ]) {
    const changed = {
      ...original,
      required: [{ ...(original.required[0] as object), ...change }],
    };
    assert.equal(
      recordProblem(".", {
        reviews: [{ ...changed, panel_seal: sealPanel(".", {}, changed) }],
      })?.reason,
      "review-inconsistent",
    );
  }
});
