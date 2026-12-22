import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "./_panel.ts";
import { finding, missing, optional, required } from "./_evidence.ts";
import {
  project,
  tracked,
  effective,
  sealPanel,
} from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import {
  exchangeNeeded,
  tokenFor,
  type Stage,
  type Report,
  type Vote,
} from "../scripts/evidence.ts";
test("a successful watch preserves confirmed duplicate relationships when both proofs fail again", () => {
  const check = missing.self.treatments[0];
  const good = {
    ...check,
    current: { verdict: "passes" as const, output: "ok" },
    treatment: "not-shown" as const,
  };
  const history: Record<string, unknown>[] = [];
  function add(
    cases: Report[],
    choices: Partial<Vote>[],
    monitored: Report[] = [],
  ) {
    const fresh = cases.filter((c) => c.origin === "new");
    const source = {
      ...missing,
      round: history.length + 1,
      tree: "t" + history.length,
      self: {
        ...missing.independent,
        findings: fresh.map((c) => c.finding),
        treatments: fresh.map((c) => c.check),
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
      stages: cases.length
        ? [
            {
              phase: "initial" as const,
              cases,
              votes: { self: votes, independent: votes },
            },
          ]
        : ([] as Stage[]),
    };
    if (exchangeNeeded(panel.stages)) {
      const exchanged = cases.map((c, i) =>
        answer({ ...c, token: tokenFor("d", "reconsider", c) }, choices[i]),
      );
      panel.stages.push({
        phase: "reconsider",
        cases,
        votes: { self: exchanged, independent: exchanged },
      });
    }
    const r = { ...source, panel, ...project(panel, history, source) };
    history.push({ ...r, panel_seal: sealPanel(".", {}, r) });
    assert.equal(recordProblem(".", { reviews: history }), null);
    return r;
  }
  const cases = [1, 2].map((n) => ({
    key: "1-self-" + n,
    origin: "new" as const,
    side: "self" as const,
    finding: {
      ...finding,
      action: "return " + (n + 1),
      proof: { ...finding.proof, path: n + ".test.ts" },
    },
    check: good,
  }));
  const one = add(cases, [
    optional,
    { ...optional, duplicate: cases[0].key, depends_on: [cases[0].key] },
  ]);
  assert.ok(one.evidence);
  assert.equal(one.evidence[0].identity, one.evidence[1].identity);
  assert.deepEqual(one.evidence[1].depends_on, []);
  const two = add(
    [],
    [],
    tracked(one, "d", history).map((t) => ({ ...t, check: good })),
  );
  const next = tracked(two, "d", history).map((t) => ({ ...t, check }));
  const split = add(next, [
    {},
    { ...required, separation: "Distinct production caller and effect" },
  ]);
  assert.deepEqual(split.evidence?.[1].depends_on, [cases[0].key]);
  assert.deepEqual(effective(split).repairable, []);
  history.pop();
  const three = add(next, [required, { ...required, expected: "3" }]);
  assert.equal(exchangeNeeded(three.panel.stages.slice(0, 1)), true);
  assert.equal(effective(three).pending.length, 2);
  const votes = next.map((c, i) =>
    answer(
      { ...c, token: tokenFor("d", "reconsider", c) },
      i ? { ...required, expected: "3" } : required,
    ),
  );
  const reconsider = {
    phase: "reconsider" as const,
    cases: next,
    votes: { self: votes, independent: votes },
  };
  const panel = { ...three.panel, stages: [three.panel.stages[0], reconsider] };
  assert.deepEqual(
    effective(project(panel, history.slice(0, 2), three)).repairable,
    [],
  );
  votes[1].expected = votes[0].expected;
  assert.equal(
    effective(project(panel, history.slice(0, 2), three)).pending.length,
    0,
  );
  assert.notDeepEqual(
    effective(three).repairable.map((x) => x.action),
    ["return 2", "return 3"],
  );
});
