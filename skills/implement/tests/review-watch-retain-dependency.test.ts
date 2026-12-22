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
test("a passing watch cannot forget its dependency on an unresolved question", () => {
  const bad = missing.self.treatments[0],
    good = {
      ...bad,
      current: { verdict: "passes" as const, output: "ok" },
      treatment: "not-shown" as const,
    };
  const history: Record<string, unknown>[] = [];
  function add(cases: Report[], choices: Partial<Vote>[]) {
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
      monitored: [],
      stages: [
        {
          phase: "initial" as const,
          cases,
          votes: { self: votes, independent: votes },
        },
      ],
    };
    const r = { ...source, panel, ...project(panel, history, source) };
    history.push({ ...r, panel_seal: sealPanel(".", {}, r) });
    assert.equal(recordProblem(".", { reviews: history }), null);
    return r;
  }
  const c = {
    key: "1-self-1",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: good,
  };
  const a = add(
    [
      { ...c, check: bad },
      {
        ...c,
        key: "1-self-2",
        finding: { ...finding, condition: "release()" },
      },
    ],
    [{}, { ...optional, depends_on: [c.key] }],
  );
  const next = tracked(a, "d", history).map((x) => ({ ...x, check: bad }));
  const b = add(next, [{}, required]);
  assert.deepEqual(
    effective(b).pending.map((x) => x.key),
    [c.key],
  );
  assert.deepEqual(effective(b).repairable, []);
});
