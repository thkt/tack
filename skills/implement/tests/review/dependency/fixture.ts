import { replayProblem } from "../fixtures/replay.ts";
import {
  panelContext,
  appendReview,
} from "../../../scripts/review/decisions.ts";
import { tracked } from "../../../scripts/review/findings.ts";
import assert from "node:assert/strict";

import {
  type Report,
  type Evaluation,
} from "../../../scripts/review/evidence.ts";
import { initialPanel, finding, missing } from "../fixtures/evidence.ts";
export function dependencyHistory() {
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
    choices: Partial<Evaluation>[],
    monitored: Report[] = [],
  ) {
    const news = cases.filter((c) => c.origin === "new");
    const src = {
      issue_digest: "d",
      independent: missing.independent,
      round: history.length + 1,
      tree: "t" + history.length,
      self: {
        findings: news.map((c) => c.finding),
        treatments: news.map((c) => c.check),
      },
    };
    const panel = initialPanel(cases, choices, monitored);
    const { updated, saved, problem } = appendReview(
      ".",
      { reviews: history },
      src,
      panel,
    );
    assert.equal(problem, null);
    assert.equal(replayProblem(updated), null);
    assert.ok(Array.isArray(saved.required));
    const record = { ...saved, required: saved.required };
    history.push(record);
    return tracked(record, "d");
  }
  return { add, history, bad, good, fresh };
}

export function cleanReview(issue_digest: string) {
  const side = { findings: [], treatments: [], previous: [] };
  const record = {
    round: 2,
    issue_digest,
    self: side,
    independent: side,
    tree: "other",
    verdict: "accepted",
    required: [],
    rechecks: [],
  };
  return { ...record, empty_seal: panelContext(".", {}, record) };
}

export function pendingReview() {
  const { fresh, add, history } = dependencyHistory();
  add([fresh("1-self-1")], [{}]);
  const first = history[0];
  assert.ok(Array.isArray(first.pending) && first.pending.length === 1);
  return first;
}
