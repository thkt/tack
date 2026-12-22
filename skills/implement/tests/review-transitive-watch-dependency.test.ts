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
test("a relapsing watch remains blocked through another relapsing watch", () => {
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
