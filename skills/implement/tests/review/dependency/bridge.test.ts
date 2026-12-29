import test from "node:test";
import assert from "node:assert/strict";
import { dependencyHistory } from "./fixture.ts";
import { effective } from "../../../scripts/review/decisions.ts";
import { recordProblem } from "../../../scripts/review/history.ts";
import { emptyProof } from "../fixtures/panel.ts";
import { finding, optional, required } from "../fixtures/evidence.ts";
test("omitting a proofless optional case must not erase a transitive dependency", () => {
  const { history, add, bad, fresh } = dependencyHistory();
  const b = {
    ...fresh("1-self-2"),
    finding: { ...finding, proof: emptyProof },
    check: {
      current: null,
      base: null,
      treatment: "quoted" as const,
      quote_valid: true,
    },
  };
  const next = add(
    [fresh("1-self-1"), b, fresh("1-self-3")],
    [
      {},
      { ...optional, depends_on: ["1-self-1"] },
      { ...required, depends_on: ["1-self-2"] },
    ],
  );
  assert.deepEqual(effective(history[0]).repairable, []);
  assert.ok(!next.some((x) => x.key === b.key));
  const active = next.map((x) =>
    x.origin === "required"
      ? {
          ...x,
          check: bad,
          recheck: {
            key: x.key,
            state: "open" as const,
            current: bad.current,
            reason: "fails" as const,
          },
        }
      : { ...x, check: bad },
  );
  add(active, [required, {}]);
  const stored = JSON.parse(JSON.stringify({ reviews: history }));
  assert.equal(recordProblem(".", stored), null);
  assert.deepEqual(
    effective(stored.reviews[1]).pending.map((x) => x.key),
    ["1-self-1"],
  );
  assert.deepEqual(effective(stored.reviews[1]).repairable, []);
  history.pop();
  add(active, [required, optional]);
  assert.deepEqual(
    effective(history[1]).repairable.map((x) => x.key),
    ["1-self-3"],
  );
});
