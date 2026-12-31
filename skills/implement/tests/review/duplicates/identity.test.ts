import { replayProblem } from "../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { project } from "../../../scripts/review/verdict.ts";
import { sealPanel } from "../../../scripts/review/records.ts";
import { decisionTarget } from "../../../scripts/review/decisions.ts";
import { tracked, effective } from "../../../scripts/review/findings.ts";
import {
  tokenFor,
  type Report,
  type Evaluation,
} from "../../../scripts/review/evidence.ts";
import { sha256 } from "../../../scripts/launch/state.ts";
import { answer, emptyProof } from "../fixtures/answers.ts";
import { finding, required } from "../fixtures/evidence.ts";
test("an unrelated repair retains an established duplicate when both reports remain unchanged", () => {
  const check = {
    current: null,
    base: null,
    treatment: "quoted" as const,
    quote_valid: true,
  };
  const reports = [
    finding,
    { ...finding, problem: "same ordering issue" },
    { ...finding, condition: "release" },
  ].map((f, i) => ({
    key: "1-self-" + (i + 1),
    side: "self" as const,
    origin: "new" as const,
    finding: { ...f, proof: emptyProof },
    check,
  }));
  const history: Record<string, unknown>[] = [];
  function add(
    cases: Report[],
    choices: Partial<Evaluation>[],
    previous: unknown[] = [],
  ) {
    const fresh = cases.filter((c) => c.origin === "new");
    const side = {
      findings: fresh.map((c) => c.finding),
      treatments: fresh.map(() => check),
      previous,
    };
    const r = {
      round: history.length + 1,
      tree: "t" + history.length,
      issue_digest: "d",
      self: side,
      independent: { findings: [], treatments: [], previous },
    };
    const evaluations = cases.map((c, i) =>
      answer({ ...c, token: tokenFor("ctx", "initial", c) }, choices[i]),
    );
    const panel = {
      context: "ctx",
      monitored: [],
      lines: [finding.quote],
      scope: {},
      stages: [
        {
          phase: "initial" as const,
          cases,
          evaluations,
        },
      ],
    };
    const result = { ...r, panel, ...project(panel, history, r) };
    history.push({ ...result, panel_seal: sealPanel(".", {}, result) });
  }
  add(reports, [{}, { duplicate: "1-self-1" }, required]);
  add(
    tracked(history[0], "d").map((c) => ({ ...c, check })),
    [{ judgment: "optional" }, {}, {}],
    [{ key: "1-self-3", state: "fixed", reason: "release repaired" }],
  );
  const last = history[1],
    target = decisionTarget(".", {}, last),
    key = "1-self-1",
    judgment = "waive",
    reason = "order unspecified";
  last.decisions = [
    {
      target,
      key,
      judgment,
      reason,
      seal: sha256(JSON.stringify([target, key, judgment, reason])),
    },
  ];
  const stored = JSON.parse(JSON.stringify({ reviews: history }));
  assert.equal(replayProblem(stored), null);
  assert.deepEqual(
    effective(stored.reviews[1]).pending.map((c) => c.key),
    [],
  );
});
