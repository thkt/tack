import { sha256 } from "../scripts/launch-state.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { panelContext } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
test("an empty review cannot be reassigned to a later capture", () => {
  const side = { findings: [], treatments: [], previous: [] };
  const stored = { base: "b" };
  const record = {
    round: 1,
    tree: "t",
    issue_digest: "d",
    capture: 1,
    self: side,
    independent: side,
    required: [],
    rechecks: [],
    verdict: "accepted",
  };
  const { capture: _, ...without } = record;
  const plain = { ...without, empty_seal: panelContext(".", stored, without) };
  assert.equal(recordProblem(".", { ...stored, reviews: [plain] }), null);
  assert.equal(
    recordProblem(".", { ...stored, reviews: [{ ...plain, capture: 1 }] })
      ?.reason,
    "review-inconsistent",
  );
  const sealed = { ...record, empty_seal: panelContext(".", stored, record) };
  assert.equal(
    recordProblem(".", {
      ...stored,
      reviews: [{ ...without, empty_seal: sealed.empty_seal }],
    })?.reason,
    "review-inconsistent",
  );
  assert.equal(recordProblem(".", { ...stored, reviews: [sealed] }), null);
  assert.equal(
    recordProblem(".", { ...stored, reviews: [{ ...sealed, capture: 2 }] })
      ?.reason,
    "review-inconsistent",
  );
});

test("the previous empty seal remains readable for a review without media", () => {
  const side = { findings: [], treatments: [], previous: [] };
  const record = {
    round: 1,
    tree: "t",
    issue_digest: "d",
    self: side,
    independent: side,
    required: [],
    rechecks: [],
    verdict: "accepted",
  };
  const empty_seal = sha256(
    JSON.stringify([[".", null, null, "d", 1, "t"], "b", side, side]),
  );
  const check = (extra: object) =>
    recordProblem(".", {
      base: "b",
      reviews: [{ ...record, empty_seal, ...extra }],
    });
  assert.equal(check({}), null);
  assert.equal(check({ capture: 1 })?.reason, "review-inconsistent");
});
