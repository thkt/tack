import test from "node:test";
import assert from "node:assert/strict";
import { effective } from "../../../../scripts/review/decisions.ts";
import { dependencyHistory } from "../fixture.ts";
import { optional, required } from "../../fixtures/evidence.ts";

const question = "1-self-1";
const dependent = "1-self-2";

function assertBlocked(review: Record<string, unknown>) {
  const active = effective(review);
  assert.deepEqual(
    active.pending.map((x) => x.key),
    [question],
  );
  assert.deepEqual(
    active.required.map((x) => x.key),
    [dependent],
  );
  assert.deepEqual(active.repairable, []);
}

test("a passing watch cannot forget its dependency on an unresolved question", () => {
  const { add, fresh, good, bad, history } = dependencyHistory();
  const next = add(
    [fresh(question), fresh(dependent, good)],
    [{}, { ...optional, depends_on: [question] }],
  );
  add(
    next.map((item) => ({ ...item, check: bad })),
    [{}, required],
  );
  assertBlocked(history[1]);
});

for (const both of [false, true])
  test(
    both
      ? "two relapsing watches retain their dependency"
      : "a relapsing watch remains blocked by its unresolved dependency",
    () => {
      const { add, fresh, good, bad, history } = dependencyHistory();
      const next = add(
        [fresh(question), fresh(dependent)],
        [{}, { ...required, depends_on: [question] }],
      );
      assertBlocked(history[0]);
      const watches = add(
        next.map((item) =>
          item.origin === "required"
            ? {
                ...item,
                check: good,
                recheck: {
                  key: item.key,
                  state: "fixed" as const,
                  reason: "passes",
                  current: good.current,
                },
              }
            : { ...item, check: both ? good : bad },
        ),
        [optional, both ? optional : {}],
      );
      assert.ok(Array.isArray(history[1].evidence));
      assert.deepEqual(history[1].evidence[0].depends_on, [question]);
      assert.deepEqual(
        watches.find((item) => item.key === dependent)?.prior_dependencies,
        [question],
      );
      add(
        watches.map((item) => ({ ...item, check: bad })),
        both ? [required, {}] : [{}, required],
      );
      assertBlocked(history[2]);
    },
  );
