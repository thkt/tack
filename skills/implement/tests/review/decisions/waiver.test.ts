import { replayProblem } from "../fixtures/replay.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  effective,
  reviewReferences,
} from "../../../scripts/review/findings.ts";
import { assess, failed } from "../fixtures/evidence.ts";

test("a waiver for a changed or unknown recheck cannot exclude the original result", () => {
  const key = "1-self-1";
  const original = assess({ quote: "read(null) => 2" }, failed, failed);
  for (const current of [
    { verdict: "fails", output: "Expected: 2\nReceived: 9" },
    null,
  ]) {
    const history = [
      {
        round: 1,
        issue_digest: "d",
        required: [{ key }],
        evidence: [{ key, ...original }],
      },
      {
        round: 2,
        issue_digest: "d",
        required: [{ key, reopened: [{ side: "launch" }] }],
        rechecks: [{ key, state: "open", current }],
        decisions: [
          { key, judgment: "waive", reason: "9 is an allowed result" },
        ],
      },
    ];
    const [ref] = reviewReferences(history, "d").waivers;
    assert.equal(ref.evidence, undefined);
    assert.deepEqual(ref.recheck?.current, current);
  }
});

test("the same result reported again during the recheck shares the human decision", () => {
  const assessment = assess();
  const record = {
    required: [{ key: "1-self-1" }],
    pending: [{ key: "2-independent-1" }],
    evidence: [
      {
        key: "1-self-1",
        identity: assessment.identity,
      },
      { key: "2-independent-1", ...assessment },
    ],
    decisions: [
      { key: "1-self-1", judgment: "waive", reason: "the result is allowed" },
    ],
  };
  assert.deepEqual(effective(record).pending, []);
});

test("a recheck observation cannot authorize its own waiver in a saved review", () => {
  const key = "1-self-1";
  const required = [{ key, reopened: [{ side: "launch" }] }];
  const copied = {
    key,
    identity: assess().identity,
    inherited: { round: 1, key },
  };
  const record = { round: 2, required, carried_evidence: [copied] };
  assert.deepEqual(effective(record).required, required);
  assert.equal(
    replayProblem({ reviews: [record] })?.reason,
    "review-inconsistent",
  );
});
