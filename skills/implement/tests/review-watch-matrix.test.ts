import test from "node:test";
import assert from "node:assert/strict";
import {
  project,
  tracked,
  effective,
  sealPanel,
} from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { type Report, type Vote, tokenFor } from "../scripts/evidence.ts";
import { answer } from "./_panel.ts";
import { finding, missing, optional, required } from "./_evidence.ts";
for (let mask = 0; mask < 32; mask++)
  test("direct dependencies survive watch and replay " + mask, () => {
    const history: Record<string, unknown>[] = [],
      bad = missing.self.treatments[0],
      good = {
        ...bad,
        current: { verdict: "passes" as const, output: "ok" },
        treatment: "not-shown" as const,
      };
    const fresh = (key: string, check: Report["check"] = bad) => ({
      key,
      origin: "new" as const,
      side: "self" as const,
      finding: { ...finding, condition: key },
      check,
    });
    function add(
      cases: Report[],
      choices: Partial<Vote>[],
      monitored: Report[] = [],
    ) {
      const news = cases.filter((c) => c.origin === "new");
      const src = {
        ...missing,
        round: history.length + 1,
        tree: "t" + history.length,
        self: {
          findings: news.map((c) => c.finding),
          treatments: news.map((c) => c.check),
        },
      };
      const votes = cases.map((c, i) =>
        answer({ ...c, token: tokenFor("d", "initial", c) }, choices[i]),
      );
      const panel = {
        context: "d",
        lines: [finding.quote],
        scope: {},
        monitored,
        stages: [
          {
            phase: "initial" as const,
            cases,
            votes: { self: votes, independent: votes },
          },
        ],
      };
      const r = { ...src, panel, ...project(panel, history, src) };
      history.push({ ...r, panel_seal: sealPanel(".", {}, r) });
      assert.equal(recordProblem(".", { reviews: history }), null);
      return tracked(r, "d", history);
    }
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
