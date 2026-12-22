import test from "node:test";
import assert from "node:assert/strict";
import { tokenFor, type Report } from "../scripts/evidence.ts";
import { answer } from "./_panel.ts";
import {
  project,
  tracked,
  sealPanel,
  effective,
} from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { finding, failed } from "./_evidence.ts";
test("a passing legacy proof remains monitored after migration", () => {
  const key = "1-self-1";
  const { evidence: _, ...old } = finding;
  const first = {
    round: 1,
    issue_digest: "d",
    tree: "a",
    verdict: "rejected",
    required: [
      {
        ...old,
        key,
        side: "self",
        basis: "quoted",
        current: failed,
        base: failed,
        reopened: [],
      },
    ],
  };
  const second = {
    round: 2,
    issue_digest: "d",
    tree: "b",
    verdict: "accepted",
    required: [],
    rechecks: [
      {
        key,
        state: "fixed",
        current: { verdict: "passes", output: "" },
        reason: "passes",
      },
    ],
  };
  assert.equal(recordProblem(".", { reviews: [first, second] }), null);
  assert.deepEqual(
    tracked(second, "d", [first, second]).map((item) => item.key),
    [key],
  );

  const history = [first, second];
  const watch = tracked(second, "d", history)[0];
  const pass = { verdict: "passes" as const, output: "ok" };
  const monitored = [
    {
      ...watch,
      check: {
        current: pass,
        base: failed,
        treatment: "not-shown" as const,
        quote_valid: true,
      },
    },
  ];
  const empty = { findings: [], treatments: [], previous: [] };
  const source = {
    round: 3,
    tree: "c",
    issue_digest: "d",
    self: empty,
    independent: empty,
  };
  const panel = {
    context: "ctx",
    lines: [finding.quote],
    scope: {},
    monitored,
    stages: [],
  };
  const indexed = { ...panel, watch_results: true as const };
  const projection = project(indexed, history, source);
  assert.deepEqual(projection.rechecks, [
    { key, state: "watch", current: pass },
  ]);
  const damaged = { ...source, panel: indexed, ...projection, rechecks: [] };
  const tampered = { ...damaged, panel_seal: sealPanel(".", {}, damaged) };
  assert.equal(
    recordProblem(".", { reviews: [...history, tampered] })?.reason,
    "review-inconsistent",
  );
  const result = { ...source, panel, ...project(panel, history, source) };
  const saved = { ...result, panel_seal: sealPanel(".", {}, result) };
  const reviews = JSON.parse(JSON.stringify([...history, saved]));
  assert.equal(recordProblem(".", { reviews }), null);
  assert.deepEqual(tracked(saved, "new", reviews), []);
  assert.deepEqual(tracked(saved, "d", reviews), [watch]);
  assert.throws(() => project({ ...panel, monitored: [] }, history, source));
  for (const current of [
    failed,
    { verdict: "unrunnable" as const, reason: "timeout" as const, output: "" },
  ]) {
    const report: Report = {
      ...watch,
      check: { current, base: failed, treatment: "quoted", quote_valid: true },
    };
    assert.throws(() =>
      project({ ...panel, monitored: [report] }, history, source),
    );
    const vote = answer({
      ...report,
      token: tokenFor("ctx", "initial", report),
    });
    const stages = [
      {
        phase: "initial" as const,
        cases: [report],
        votes: { self: [vote], independent: [vote] },
      },
    ];
    const next = project({ ...indexed, monitored: [], stages }, reviews, {
      ...source,
      round: 4,
      tree: "d",
    });
    assert.deepEqual(next.rechecks, [{ key, state: "watch", current }]);
    assert.equal(next.verdict, "rejected");
    assert.deepEqual(
      effective(next).pending.map((entry) => entry.key),
      [key],
    );
    const waived = {
      ...next,
      issue_digest: "d",
      decisions: [{ key, judgment: "waive", reason: "excluded" }],
    };
    assert.deepEqual(tracked(waived, "d", [...reviews, waived]), []);
  }
});
