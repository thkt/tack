import { replayProblem } from "../fixtures/replay.ts";
import { dependencyHistory } from "../dependency/fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  consensus,
  checkVotes,
  tokenFor,
} from "../../../scripts/review/evidence.ts";
import { sha256 } from "../../../scripts/launch/state.ts";
import {
  targetOf,
  project,
  decisionTarget,
  sealPanel,
} from "../../../scripts/review/decisions.ts";
import { effective } from "../../../scripts/review/findings.ts";
import { finding, failed, required, optional } from "../fixtures/evidence.ts";
import { answer } from "../fixtures/panel.ts";
test("confirmation retains the specification line both reviewers cited", () => {
  const key = "3-self-1",
    line = finding.quote;
  const check = {
    treatment: "fails-on-both" as const,
    quote_valid: false,
    current: failed,
    base: failed,
  };
  const item = {
    key,
    side: "self" as const,
    origin: "new" as const,
    finding: { ...finding, quote: "" },
    check,
  };
  const report = { ...item, token: tokenFor("d", "initial", item) };
  const stage = {
    phase: "initial" as const,
    cases: [item],
    votes: {
      self: [answer(report, { ...required, quote: line })],
      independent: [answer(report, { quote: line })],
    },
  };
  checkVotes(stage, "d", [line], []);
  const evidence = consensus(stage);
  assert.equal(evidence[0].priority, "pending");
  const pending = [targetOf(key, "self", item.finding, check, evidence[0])];
  const third = {
    round: 3,
    issue_digest: "d",
    required: [],
    pending,
    evidence,
    decisions: [
      {
        key,
        judgment: "require",
        reason: "The cited agreement covers this input",
      },
    ],
  };
  const active = effective(third);
  assert.equal(active.repairable.length, 1);
  assert.equal(active.repairable[0].quote, finding.quote);
});

test("after two repairs the shared citation survives saving, confirmation and resume", () => {
  const pass = { verdict: "passes" as const, output: "ok" };
  const fixed = (round: number) => ({
    key: round + "-self-1",
    current: pass,
    state: "fixed" as const,
    reason: "passes now",
  });
  const { add, history, fresh: report, good } = dependencyHistory();
  const [one] = add([report("1-self-1")], [required]);
  const [two, watch] = add(
    [{ ...one, check: good, recheck: fixed(1) }, report("2-self-1")],
    [optional, required],
  );
  const key = "3-self-1";
  const fresh = {
    key,
    origin: "new" as const,
    side: "self" as const,
    finding: { ...finding, quote: "" },
    check: {
      treatment: "fails-on-both" as const,
      quote_valid: false,
      current: failed,
      base: failed,
    },
  };
  const cases = [
    {
      ...two,
      check: {
        treatment: "not-shown" as const,
        quote_valid: true,
        current: pass,
        base: failed,
      },
      recheck: fixed(2),
    },
    fresh,
  ];
  const phase = "initial" as const;
  const votes = (confirm: boolean) =>
    cases.map((c) =>
      answer(
        { ...c, token: tokenFor("d", phase, c) },
        c.key === key
          ? { ...(confirm ? required : {}), quote: finding.quote }
          : optional,
      ),
    );
  const stages = [
    {
      phase,
      cases,
      votes: { self: votes(false), independent: votes(true) },
    },
  ];
  const panel = {
    context: "d",
    lines: [finding.quote],
    scope: {},
    stages,
    monitored: [{ ...watch, check: good }],
  };
  const source = {
    round: 3,
    issue_digest: "d",
    tree: "t3",
    self: { findings: [fresh.finding], treatments: [fresh.check] },
    independent: { findings: [], treatments: [] },
  };
  const r = { ...source, panel, ...project(panel, history, source) };
  const record = { ...r, panel_seal: sealPanel(".", {}, r) };

  const target = decisionTarget(".", {}, record),
    judgment = "require",
    reason = "same obligation";
  const saved = {
    ...record,
    decisions: [
      {
        target,
        key,
        judgment,
        reason,
        seal: sha256(JSON.stringify([target, key, judgment, reason])),
      },
    ],
  };
  const stored = JSON.parse(JSON.stringify({ reviews: [...history, saved] }));
  assert.equal(replayProblem(stored), null);
  assert.equal(effective(saved).repairable[0].quote, finding.quote);
});
