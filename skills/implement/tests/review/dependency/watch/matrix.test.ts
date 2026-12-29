import test from "node:test";
import assert from "node:assert/strict";
import { dependencyHistory } from "../fixture.ts";
import { optional, required } from "../../fixtures/evidence.ts";
import { effective } from "../../../../scripts/review/decisions.ts";
import { recordProblem } from "../../../../scripts/review/history.ts";
for (let mask = 0; mask < 32; mask++)
  test("direct dependencies survive watch and replay " + mask, () => {
    const { history, bad, good, add, fresh } = dependencyHistory();
    const [a, b, c] = ["1-self-1", "1-self-2", "1-self-3"];
    const ba = !!(mask & 1),
      ca = !!(mask & 2),
      cb = !!(mask & 4);
    const pa = !!(mask & 8),
      pb = !!(mask & 16);
    const watches = add(
      [fresh(a, good), fresh(b, good), fresh(c, good)],
      [
        optional,
        { ...optional, depends_on: ba ? [a] : [] },
        { ...optional, depends_on: [...(ca ? [a] : []), ...(cb ? [b] : [])] },
      ],
    );
    add(
      watches.map((t) => ({ ...t, check: bad })),
      [pa ? {} : required, pb ? {} : required, required],
    );
    const stored = JSON.parse(JSON.stringify({ reviews: history }));
    assert.equal(recordProblem(".", stored), null);
    for (const record of [history[1], stored.reviews[1]]) {
      assert.equal(
        effective(record).repairable.some((item) => item.key === c),
        !((pa && (ca || (cb && ba))) || (pb && cb)),
      );
    }
  });
