import { replayProblem } from "../fixtures/replay.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { panelContext } from "../../../scripts/review/decisions.ts";
import { missing } from "../fixtures/evidence.ts";

test("a new review cannot omit a finding assessment from either side", () => {
  const empty = { findings: [], treatments: [], previous: [] };
  const check = (change: Record<string, unknown>) => {
    const record = {
      round: 1,
      tree: "tree",
      issue_digest: "d",
      self: empty,
      independent: empty,
      verdict: "accepted",
      required: [],
      rechecks: [],
      ...change,
    };
    return replayProblem({
      reviews: [{ ...record, empty_seal: panelContext(".", {}, record) }],
    });
  };
  assert.equal(check({}), null);
  for (const side of ["self", "independent"])
    assert.equal(
      check({ [side]: { ...missing.self, previous: [] } })?.reason,
      "review-inconsistent",
      side,
    );
});
