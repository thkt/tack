import test from "node:test";
import assert from "node:assert/strict";
import { recordProblem } from "../scripts/review-history.ts";
import { tracked, panelContext } from "../scripts/decisions.ts";
import { finding, failed } from "./_evidence.ts";
test("a new empty review cannot omit the legacy watch that is due", () => {
  const key = "1-self-1";
  const { evidence: _, ...old } = finding;
  const first = {
    round: 1,
    issue_digest: "d",
    tree: "a",
    verdict: "rejected",
    required: [
      {
        ...old,
        key,
        side: "self",
        basis: "quoted",
        current: failed,
        base: failed,
        reopened: [],
      },
    ],
  };
  const second = {
    round: 2,
    issue_digest: "d",
    tree: "b",
    verdict: "accepted",
    required: [],
    rechecks: [
      {
        key,
        state: "fixed",
        current: { verdict: "passes", output: "ok" },
        reason: "passes",
      },
    ],
  };
  const history = [first, second];
  assert.equal(recordProblem(".", { reviews: history }), null);
  assert.deepEqual(
    tracked(second, "d", history).map((c) => c.key),
    [key],
  );
  const side = { findings: [], treatments: [], previous: [] };
  const third = {
    round: 3,
    tree: "c",
    issue_digest: "d",
    self: side,
    independent: side,
    required: [],
    rechecks: [],
    verdict: "accepted",
  };
  const changed = { ...third, issue_digest: "other" };
  assert.equal(
    recordProblem(".", {
      reviews: [
        ...history,
        { ...changed, empty_seal: panelContext(".", {}, changed) },
      ],
    }),
    null,
  );
  const saved = { ...third, empty_seal: panelContext(".", {}, third) };
  assert.equal(
    recordProblem(".", { reviews: [...history, saved] })?.reason,
    "review-inconsistent",
  );
});
