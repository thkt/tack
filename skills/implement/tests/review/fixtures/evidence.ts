import {
  checkVotes,
  consensus,
  tokenFor,
  type Vote,
  type Report,
  type Stage,
} from "../../../scripts/review/evidence.ts";
import { answer } from "./panel.ts";
import type { Finding, Treated } from "../../../scripts/review/treatments.ts";

export const failed = {
  verdict: "fails" as const,
  output: "Expected: 2\nReceived: 1",
};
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
) {
  const report: Report = {
    key: "1-self-1",
    side: "self",
    finding: item,
    check,
    origin: "new",
  };
  const context = JSON.stringify(lines);
  const token = tokenFor(context, "initial", report);
  const vote = answer(
    { ...report, token },
    { missing: ["observed difference"], ...choice },
  );
  const stage: Stage = {
    phase: "initial",
    cases: [report],
    votes: { self: [vote], independent: [structuredClone(vote)] },
  };
  checkVotes(stage, context, [item.quote, ...lines], []);
  const { key: _, ...result } = consensus(stage)[0];
  return result;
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
