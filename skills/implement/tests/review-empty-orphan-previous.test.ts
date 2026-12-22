import test from "node:test";
import assert from "node:assert/strict";
import { panelContext } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
test("a sealed empty round rejects orphan judgments", () => {
  const side = { findings: [], treatments: [], previous: [] };
  const check = (previous: unknown[], reviewer = "self") => {
    const r = {
      round: 1,
      tree: "t",
      issue_digest: "d",
      required: [],
      verdict: "accepted",
      rechecks: [],
      self: side,
      independent: side,
      [reviewer]: { ...side, previous },
    };
    return recordProblem(".", {
      reviews: [{ ...r, empty_seal: panelContext(".", {}, r) }],
    });
  };
  assert.equal(check([]), null);
  for (const state of ["fixed", "withdrawn", "open"])
    for (const reviewer of ["self", "independent"])
      assert.equal(
        check([{ key: "unknown", state, reason: "checked" }], reviewer)?.reason,
        "review-inconsistent",
      );
});
