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
import { type Report, type Vote, tokenFor } from "../scripts/evidence.ts";
test("a relapsing watch remains blocked by its unresolved dependency", () => {
  const check = missing.self.treatments[0],
    good = {
      ...check,
      current: { verdict: "passes" as const, output: "ok" },
      treatment: "not-shown" as const,
    };
  const history: Record<string, unknown>[] = [];
  function add(cases: Report[], choices: Partial<Vote>[]) {
    const fresh = cases.filter((c) => c.origin === "new");
    const src = {
      ...missing,
      round: history.length + 1,
      tree: "t" + history.length,
      self: {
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
    const r = { ...src, panel, ...project(panel, history, src) };
    history.push({ ...r, panel_seal: sealPanel(".", {}, r) });
    return r;
  }
  const fresh = (n: number) => ({
    key: "1-self-" + n,
    origin: "new" as const,
    side: "self" as const,
    finding: { ...finding, condition: "case" + n },
    check,
  });
  const one = add(
    [fresh(1), fresh(2)],
    [{}, { ...required, depends_on: ["1-self-1"] }],
  );
  assert.deepEqual(effective(one).repairable, []);
  const next = tracked(one, "d", history).map((t) =>
    t.origin === "required"
      ? {
          ...t,
          check: good,
          recheck: {
            key: t.key,
            state: "fixed" as const,
            reason: "passes",
            current: good.current,
          },
        }
      : { ...t, check },
  );
  const two = add(next, [optional, {}]);
  assert.deepEqual(two.evidence?.[0].depends_on, ["1-self-1"]);
  const three = add(
    tracked(two, "d", history).map((t) => ({ ...t, check })),
    [{}, required],
  );
  assert.equal(recordProblem(".", { reviews: history }), null);
  assert.deepEqual(
    effective(three).pending.map((x) => x.key),
    ["1-self-1"],
  );
  assert.deepEqual(effective(three).repairable, []);
});
