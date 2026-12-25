import test from "node:test";
import assert from "node:assert/strict";
import { project, tracked, sealPanel } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { tokenFor } from "../scripts/evidence.ts";
import { answer, emptyProof } from "./_panel.ts";
import { finding, missing, optional } from "./_evidence.ts";
test("a panel cannot erase a required previous judgment during replay", () => {
  const key = "1-self-1",
    check = {
      current: null,
      base: null,
      quote_valid: true,
      treatment: "quoted" as const,
    };
  const { evidence: _, ...old } = finding;
  const first = {
    round: 1,
    tree: "a",
    issue_digest: "d",
    verdict: "rejected",
    required: [
      {
        ...old,
        proof: emptyProof,
        key,
        side: "self" as const,
        basis: "quoted",
        current: null,
        base: null,
        reopened: [],
      },
    ],
  };
  const item = { ...tracked(first, "d")[0], check };
  const side = {
    ...missing.independent,
    previous: [{ key, state: "fixed", reason: "checked" }],
  };
  const read = (previous: typeof side.previous) => {
    const src = {
      round: 2,
      tree: "b",
      issue_digest: "d",
      self: side,
      independent: { ...side, previous },
    };
    const v = answer(
      { ...item, token: tokenFor("d", "initial", item) },
      optional,
    );
    const panel = {
      context: "d",
      scope: {},
      lines: [finding.quote],
      monitored: [],
      stages: [
        {
          phase: "initial" as const,
          cases: [item],
          votes: { self: [v], independent: [v] },
        },
      ],
    };
    const r = { ...src, panel, ...project(panel, [first], src) };
    return (
      r.verdict === "accepted" &&
      recordProblem(".", {
        reviews: [first, { ...r, panel_seal: sealPanel(".", {}, r) }],
      }) === null
    );
  };
  assert.equal(read(side.previous), true);
  assert.throws(() => read([]), /Incomplete or unexpected previous judgments/);
  assert.throws(
    () => read([...side.previous, ...side.previous]),
    /Incomplete or unexpected previous judgments/,
  );
  assert.throws(
    () => read([{ ...side.previous[0], key: "other" }]),
    /Incomplete or unexpected previous judgments/,
  );
});
