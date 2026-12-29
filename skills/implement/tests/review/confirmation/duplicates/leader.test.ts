import test from "node:test";
import assert from "node:assert/strict";
import { dependencyHistory } from "../../dependency/fixture.ts";
import { effective } from "../../../../scripts/review/decisions.ts";
import { recordProblem } from "../../../../scripts/review/history.ts";
import { optional, required } from "../../fixtures/evidence.ts";
test("a relapsing duplicate stays blocked through its silently monitored leader", () => {
  const { history, add, bad, good, fresh } = dependencyHistory();
  const [a, b, c] = add(
    [fresh("1-self-1", bad), fresh("1-self-2", good), fresh("1-self-3", good)],
    [
      {},
      { ...optional, depends_on: ["1-self-1"] },
      { ...optional, duplicate: "1-self-2" },
    ],
  );
  assert.equal(c.prior_duplicate?.key, b.key);
  add(
    [
      { ...a, check: bad },
      { ...c, check: bad },
    ],
    [{}, required],
    [{ ...b, check: good }],
  );
  const stored = JSON.parse(JSON.stringify({ reviews: history }));
  assert.equal(recordProblem(".", stored), null);
  assert.deepEqual(
    effective(stored.reviews[1]).pending.map((x) => x.key),
    [a.key],
  );
  assert.deepEqual(effective(stored.reviews[1]).repairable, []);
  history.pop();
  add(
    [
      { ...a, check: bad },
      { ...c, check: bad },
    ],
    [{}, { ...required, separation: "new evidence" }],
    [{ ...b, check: good }],
  );
  assert.deepEqual(
    effective(history[1]).repairable.map((x) => x.key),
    [c.key],
  );
});
