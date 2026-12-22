import test from "node:test";
import assert from "node:assert/strict";
import { project, tracked, sealPanel } from "../scripts/decisions.ts";
import { recordProblem, convergenceStop } from "../scripts/review-history.ts";
import { type Report, type Vote, tokenFor } from "../scripts/evidence.ts";
import { answer } from "./_panel.ts";
import { finding, missing, optional, required } from "./_evidence.ts";
test("a failed optional proof promoted after a new caller counts at its first round", () => {
  interface Round extends Record<string, unknown> {
    required: unknown[];
  }
  const history: Round[] = [],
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
  function add(cases: Report[], choices: Partial<Vote>[]) {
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
    assert.equal(recordProblem(".", { reviews: history }), null);
    return tracked(r, "d", history);
  }
  const a = add([fresh("1-self-1")], [optional]);
  const b = add(
    [{ ...a[0], check: bad }, fresh("2-self-1")],
    [optional, required],
  );
  assert.equal(convergenceStop(".", { reviews: history }, history[1]), null);
  add(
    [
      ...b.map((c) =>
        c.origin === "required"
          ? {
              ...c,
              check: good,
              recheck: {
                key: c.key,
                state: "fixed" as const,
                current: good.current,
                reason: "passes",
              },
            }
          : { ...c, check: bad },
      ),
      fresh("3-self-1"),
    ],
    [optional, required, required],
  );
  const stop = convergenceStop(".", { reviews: history }, history[2]);
  assert.ok(stop?.kind === "stop" && stop.reason === "not-settling");
  assert.ok(stop.detail.includes("round 1 (1-self-1)"));
});
