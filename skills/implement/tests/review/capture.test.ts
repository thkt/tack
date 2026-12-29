import { sha256 } from "../../scripts/launch/state.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { appendReview, panelContext } from "../../scripts/review/decisions.ts";
import { recordProblem } from "../../scripts/review/history.ts";

const side = { findings: [], treatments: [], previous: [] };
const stored = { base: "b" };
const source = {
  round: 1,
  tree: "t",
  issue_digest: "d",
  self: side,
  independent: side,
};
const empty = { ...source, required: [], rechecks: [], verdict: "accepted" };

test("an empty review cannot be reassigned to a later capture", () => {
  const save = (capture?: number) => {
    const { saved, problem } = appendReview(
      ".",
      stored,
      [],
      capture === undefined ? source : { ...source, capture },
    );
    assert.equal(problem, null);
    assert.equal(saved.capture, capture);
    assert.equal(saved.verdict, "accepted");
    return saved;
  };
  const check = (record: object) =>
    recordProblem(".", { ...stored, reviews: [record] });
  const plain = save();
  const sealed = save(1);
  const { capture: _, ...removed } = sealed;
  assert.equal(check(plain), null);
  assert.equal(check(sealed), null);
  for (const changed of [
    { ...plain, capture: 1 },
    removed,
    { ...sealed, capture: 2 },
  ])
    assert.equal(check(changed)?.reason, "review-inconsistent");
});

test("the previous empty seal is rejected for a review without media", () => {
  const empty_seal = sha256(
    JSON.stringify([[".", null, null, "d", 1, "t"], "b", side, side]),
  );
  const check = (extra: object) =>
    recordProblem(".", {
      base: "b",
      reviews: [{ ...empty, empty_seal, ...extra }],
    });
  assert.equal(check({})?.reason, "review-inconsistent");
  assert.equal(check({ capture: 1 })?.reason, "review-inconsistent");
});

test("a sealed empty round rejects orphan judgments", () => {
  const check = (previous: unknown[], reviewer = "self") => {
    const r = { ...empty, [reviewer]: { ...side, previous } };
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

test("an unfinished trial cannot be resumed as a normal accepted review", () => {
  const review = { ...empty, empty_seal: panelContext(".", stored, empty) };
  const current = { ...stored, reviews: [review] };
  assert.equal(recordProblem(".", current), null);
  for (const remainder of [{ trial: {} }, { trial_seal: "old" }])
    assert.equal(
      recordProblem(".", { ...current, ...remainder })?.reason,
      "review-inconsistent",
    );
});
