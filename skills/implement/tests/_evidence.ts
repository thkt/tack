import assert from "node:assert/strict";
import {
  checkVotes,
  consensus,
  evidenceSeal,
  tokenFor,
  type Vote,
  type Report,
  type Stage,
} from "../scripts/evidence.ts";
import { waiversOf } from "../scripts/decisions.ts";
import { answer } from "./_panel.ts";
import type { Finding, Treated } from "../scripts/treatments.ts";

export const failed = {
  verdict: "fails" as const,
  output: "Expected: 2\nReceived: 1",
};
export function failedExpectation(content: string) {
  const column = content.indexOf("toBe") + 1;
  assert.ok(column);
  return {
    ...failed,
    failures: [
      {
        line: 1,
        column,
        message: "expect(received).toBe(expected)\n\n" + failed.output,
      },
    ],
  };
}
export function initialPanel(
  cases: Report[],
  choices: Partial<Vote>[],
  monitored: Report[] = [],
) {
  const votes = cases.map((c, i) =>
    answer({ ...c, token: tokenFor("d", "initial", c) }, choices[i]),
  );
  return {
    context: "d",
    lines: [finding.quote],
    scope: {},
    monitored,
    stages: [
      {
        phase: "initial" as const,
        cases,
        votes: { self: votes, independent: votes },
      },
    ],
  };
}
export const finding = {
  quote: "Keep locks intact.",
  location: "queue.ts:1",
  condition: "read(null)",
  problem: "order differs",
  action: "fix read",
  evidence: {
    occurrence: "issue",
    expected: "2",
    observed: "1",
    impact: "wrong order",
  },
  proof: {
    kind: "test",
    path: "queue.test.ts",
    content: "expect(read(null)).toBe(2)",
    rule: "",
  },
};
export function assessment(
  item: Finding,
  check: Treated,
  choice: Partial<Vote> = {},
  lines: string[] = [],
  verified = "",
) {
  const report: Report = {
    key: "1-self-1",
    side: "self",
    finding: item,
    check,
    origin: "new",
  };
  const stage: Stage = {
    phase: "initial",
    cases: [report],
    votes: { self: [], independent: [] },
  };
  const context = JSON.stringify({ lines, verified });
  const token = tokenFor(context, stage.phase, report);
  for (const side of ["self", "independent"] as const) {
    stage.votes[side].push(
      answer(
        { ...report, token },
        { missing: ["observed difference"], ...choice },
      ),
    );
  }
  checkVotes(stage, context, [item.quote, ...lines], []);
  assert.throws(() =>
    checkVotes(stage, context + "stale", [item.quote, ...lines], []),
  );
  const { key: _, ...result } = consensus(stage)[0];
  const entry = { ...result, facts: { report, verified } };
  return { ...entry, seal: evidenceSeal(item, check, entry) };
}

export const obligation = {
  priority: "required",
  support: "agreement",
  question: "",
  missing: [],
} as const;
export const required = { ...obligation, missing: [] };
export const optional = { priority: "optional", question: "" } as const;
export const assess = (
  change: Partial<Finding> = {},
  current = failed,
  base: Treated["base"] = failed,
  choice: Partial<Vote> = {},
) =>
  assessment(
    { ...finding, ...change },
    { treatment: "quoted", quote_valid: true, current, base },
    choice,
  );

export const waived = (assessment: ReturnType<typeof assess>) => [
  {
    round: 1,
    issue_digest: "d",
    evidence: [{ key: "1-self-1", ...assessment }],
    pending: [{ ...assessment.facts.report.finding, key: "1-self-1" }],
    decisions: [
      {
        key: "1-self-1",
        judgment: "waive",
        reason: "only mocks encounter this condition",
      },
    ],
  },
];

export function application(
  history: unknown[],
  next: ReturnType<typeof assess>,
  applies: boolean,
  reason: string,
) {
  const refs = waiversOf(history, "d");
  const { report, verified } = next.facts;
  const context = JSON.stringify([refs, verified]);
  const token = tokenFor(context, "initial", report);
  const vote = answer(
    { ...report, token },
    {
      waivers: refs.map(({ key, round }) => ({ key, round, applies, reason })),
    },
  );
  const stage: Stage = {
    phase: "initial",
    cases: [report],
    votes: { self: [vote], independent: [structuredClone(vote)] },
  };
  const lines = [report.finding.quote];
  checkVotes(stage, context, lines, refs);
  const result = consensus(stage)[0];
  stage.votes.independent[0].waivers = [];
  assert.throws(() => checkVotes(stage, context, lines, refs));
  return result;
}

export const missing = {
  round: 1,
  tree: "tree",
  issue_digest: "d",
  verdict: "accepted",
  required: [],
  pending: [],
  evidence: [],
  self: {
    findings: [finding],
    treatments: [
      {
        treatment: "quoted" as const,
        quote_valid: true,
        current: failed,
        base: failed,
      },
    ],
  },
  independent: { findings: [], treatments: [] },
};

export const requiredReview = () => {
  const key = "1-self-1";
  const source = { ...finding, quote: "read(null) => 2" };
  const { evidence: _, ...fields } = source;
  const entry = {
    ...fields,
    key,
    side: "self",
    basis: "quoted",
    current: failed,
    base: failed,
    reopened: [],
  };
  return {
    ...missing,
    verdict: "rejected",
    self: { ...missing.self, findings: [source] },
    required: [entry],
    evidence: [{ key, ...assess(source, failed, failed, required) }],
  };
};
