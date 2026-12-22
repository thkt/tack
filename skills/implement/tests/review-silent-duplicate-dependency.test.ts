import test from "node:test";
import assert from "node:assert/strict";
import { dependencyHistory } from "./_dependency.ts";
import { effective } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { finding, optional, required } from "./_evidence.ts";
test("a silent duplicate cannot hide a pending dependency", () => {
  const { history, add, bad, good } = dependencyHistory(true);
  const cases = [1, 2, 3].map((n) => ({
    key: "1-self-" + n,
    origin: "new" as const,
    side: "self" as const,
    finding: {
      ...finding,
      condition: n === 3 ? "dependent" : "read(null)",
      proof: { ...finding.proof, path: n + ".test.ts" },
    },
    check: good,
  }));
  const a = add(cases, [
    optional,
    { ...optional, duplicate: "1-self-1" },
    { ...optional, depends_on: ["1-self-1"] },
  ]);
  const active = a.slice(1).map((c) => ({ ...c, check: bad })),
    silent = [{ ...a[0], check: good }];
  add(active, [{}, required], silent);
  assert.equal(recordProblem(".", { reviews: history }), null);
  assert.deepEqual(
    effective(history[1]).pending.map((x) => x.key),
    ["1-self-2"],
  );
  assert.deepEqual(effective(history[1]).repairable, []);
  history.pop();
  add(active, [{ separation: "different trigger" }, required], silent);
  assert.deepEqual(
    effective(history[1]).repairable.map((x) => x.key),
    ["1-self-3"],
  );
});
