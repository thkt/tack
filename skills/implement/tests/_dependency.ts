import assert from "node:assert/strict";
import { project, tracked, sealPanel } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { type Report, type Vote } from "../scripts/evidence.ts";
import { initialPanel, finding, missing } from "./_evidence.ts";
export function dependencyHistory(watchResults = false) {
  const history: (Record<string, unknown> & { required: unknown[] })[] = [],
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
    const panel = {
      ...initialPanel(cases, choices, monitored),
      ...(watchResults ? { watch_results: true as const } : {}),
    };
    const r = { ...src, panel, ...project(panel, history, src) };
    history.push({ ...r, panel_seal: sealPanel(".", {}, r) });
    assert.equal(recordProblem(".", { reviews: history }), null);
    return tracked(r, "d", history);
  }
  return { add, history, bad, good, fresh };
}
