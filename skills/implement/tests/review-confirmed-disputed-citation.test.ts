import test from "node:test";
import assert from "node:assert/strict";
import { consensus, checkVotes, tokenFor } from "../scripts/evidence.ts";
import { sha256 } from "../scripts/launch-state.ts";
import {
  effective,
  targetOf,
  project,
  decisionTarget,
  sealPanel,
  tracked,
} from "../scripts/decisions.ts";
import { convergenceStop, recordProblem } from "../scripts/review-history.ts";
import { finding, failed, required, optional } from "./_evidence.ts";
import { answer } from "./_panel.ts";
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
  const report = { ...item, token: tokenFor("d", "reconsider", item) };
  const stage = {
    phase: "reconsider" as const,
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
  const prior = (round: number) => ({
    round,
    issue_digest: "d",
    required: [
      {
        ...finding,
        key: round + "-self-1",
        basis: "quoted",
        current: failed,
        base: failed,
        reopened: [],
      },
    ],
  });
  const active = effective(third);
  assert.equal(active.repairable.length, 1);
  const stop = convergenceStop(
    ".",
    { reviews: [prior(1), prior(2), third] },
    active,
  );
  assert.ok(stop?.kind === "stop" && stop.reason === "not-settling");
});

test("after two repairs the shared citation survives saving, confirmation and resume", () => {
  const pass = { verdict: "passes" as const, output: "ok" };
  const prior = (round: number) => ({
    round,
    tree: "t" + round,
    issue_digest: "d",
    verdict: "rejected",
    required: [
      {
        ...finding,
        key: round + "-self-1",
        side: "self",
        basis: "quoted",
        current: failed,
        base: failed,
        reopened: [],
      },
    ],
  });
  const fixed = (round: number) => ({
    key: round + "-self-1",
    current: pass,
    state: "fixed" as const,
    reason: "passes now",
  });
  const second = { ...prior(2), rechecks: [fixed(1)] };
  const history = [prior(1), second];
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
      ...tracked(second, "d")[0],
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
  const stages = (["initial", "reconsider"] as const).map((phase) => {
    const votes = (confirm: boolean) =>
      cases.map((c) =>
        answer(
          { ...c, token: tokenFor("d", phase, c) },
          c.key === key
            ? { ...(confirm ? required : {}), quote: finding.quote }
            : optional,
        ),
      );
    return {
      phase,
      cases,
      votes: { self: votes(false), independent: votes(true) },
    };
  });
  const panel = { context: "d", lines: [finding.quote], scope: {}, stages };
  const source = {
    round: 3,
    issue_digest: "d",
    tree: "t3",
    self: { findings: [fresh.finding], treatments: [fresh.check] },
    independent: { findings: [], treatments: [] },
  };
  const r = { ...source, panel, ...project(panel, history, source) };
  const record = { ...r, panel_seal: sealPanel(".", {}, r) };
  assert.equal(
    convergenceStop(".", { reviews: [...history, record] }, effective(record)),
    null,
  );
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
  assert.equal(recordProblem(".", stored), null);
  const stop = convergenceStop(".", stored, effective(stored.reviews[2]));
  assert.ok(stop?.kind === "stop" && stop.reason === "not-settling");
  assert.ok(stop.detail.includes(finding.quote));
  assert.ok(
    stop.detail.includes(
      "round 1 (1-self-1), round 2 (2-self-1), round 3 (3-self-1)",
    ),
  );
});
