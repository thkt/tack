import { dependencyHistory } from "./dependency/fixture.ts";
import { recordProblem } from "../../scripts/review/history.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { project, sealPanel } from "../../scripts/review/decisions.ts";
import { tokenFor } from "../../scripts/review/evidence.ts";
import { answer, emptyProof } from "./fixtures/panel.ts";
import { finding, missing, optional, required } from "./fixtures/evidence.ts";
test("a panel cannot erase a required previous judgment during replay", () => {
  const key = "1-self-1",
    check = {
      current: null,
      base: null,
      quote_valid: true,
      treatment: "quoted" as const,
    };
  const { add, history, fresh } = dependencyHistory();
  const [prior] = add(
    [{ ...fresh(key, check), finding: { ...finding, proof: emptyProof } }],
    [required],
  );
  const [first] = history;
  const item = { ...prior, check };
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
