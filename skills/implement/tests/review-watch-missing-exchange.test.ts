import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "./_panel.ts";
import { finding, missing, optional, required } from "./_evidence.ts";
import { project, tracked, sealPanel } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import {
  type Report,
  type Vote,
  tokenFor,
  exchangeNeeded,
} from "../scripts/evidence.ts";
test("replay rejects a missing exchange for a new watch conflict", () => {
  const check = missing.self.treatments[0],
    good = {
      ...check,
      current: { verdict: "passes" as const, output: "ok" },
      treatment: "not-shown" as const,
    };
  const history: Record<string, unknown>[] = [];
  function make(cases: Report[], choices: Partial<Vote>[]) {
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
    return { src, panel };
  }
  function save({ src, panel }: ReturnType<typeof make>) {
    const r = { ...src, panel, ...project(panel, history, src) };
    history.push({ ...r, panel_seal: sealPanel(".", {}, r) });
    return r;
  }
  const fresh = (n: number) => ({
    key: "1-self-" + n,
    origin: "new" as const,
    side: "self" as const,
    finding: { ...finding, condition: "case" + n },
    check: good,
  });
  const one = save(
    make(
      [fresh(1), fresh(2)],
      [optional, { ...optional, duplicate: "1-self-1" }],
    ),
  );
  assert.equal(recordProblem(".", { reviews: history }), null);
  const next = tracked(one, "d", history).map((t) => ({ ...t, check }));
  const second = make(next, [required, { ...required, expected: "3" }]);
  assert.equal(exchangeNeeded(second.panel.stages), true);
  let accepted = false;
  try {
    save(second);
    accepted = recordProblem(".", { reviews: history }) === null;
  } catch {}
  assert.equal(accepted, false);
});
