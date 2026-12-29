import test from "node:test";
import assert from "node:assert/strict";
import { dependencyHistory } from "./fixture.ts";
import { optional, required } from "../fixtures/evidence.ts";
import { effective } from "../../../scripts/review/decisions.ts";
test("a relapsing watch remains blocked through another relapsing watch", () => {
  const { history, bad, good, add, fresh } = dependencyHistory();
  const a = add(
    [fresh("1-self-1"), fresh("1-self-2", good), fresh("1-self-3", good)],
    [
      {},
      { ...optional, depends_on: ["1-self-1"] },
      { ...optional, depends_on: ["1-self-2"] },
    ],
  );
  add(
    a.map((c) => ({ ...c, check: bad })),
    [{}, required, required],
  );
  assert.deepEqual(
    effective(history[1]).pending.map((x) => x.key),
    ["1-self-1"],
  );
  assert.deepEqual(effective(history[1]).repairable, []);
  history.pop();
  const cases = [
    { ...a[0], check: bad },
    { ...a[2], check: bad },
  ];
  const silent = [{ ...a[1], check: good }];
  add(cases, [{}, required], silent);
  assert.deepEqual(effective(history[1]).repairable, []);
  history.pop();
  add(cases, [optional, required], silent);
  assert.deepEqual(
    effective(history[1]).repairable.map((x) => x.key),
    ["1-self-3"],
  );
});
