import { existsSync, readFileSync } from "node:fs";
import type { Report, Vote } from "../scripts/evidence.ts";
import type { waiversOf } from "../scripts/decisions.ts";

interface TokenizedReport extends Report {
  token: string;
}

interface Input {
  exchange?: Record<string, Vote[]>;
  lines: string[];
  cases: TokenizedReport[];
  waivers: ReturnType<typeof waiversOf>;
  confirmations: { key: string }[];
  verified: string[];
  previous: { key: string; state: string }[];
  phase: string;
}

export const emptyProof = { kind: "none", path: "", content: "", rule: "" };

export function answer(
  report: TokenizedReport,
  choice: Partial<Vote> = {},
): Vote {
  const { key, token, check, finding } = report;
  return {
    key,
    token,
    current: check.current?.verdict ?? "none",
    base: check.base?.verdict ?? "none",
    comparison: { method: "none", base: "", current: "" },
    valid: true,
    verification: "Compared implementation with reported condition",
    occurrence: finding.evidence?.occurrence || "input",
    observed: finding.evidence?.observed || "missing",
    expected: finding.evidence?.expected || "documented",
    impact: finding.evidence?.impact || "no guidance",
    quote: finding.quote,
    priority: "pending",
    support: "none",
    missing: ["expected behavior"],
    question: "Which expected behavior applies?",
    depends_on: [],
    duplicate: "",
    waivers: [],
    correction: emptyProof,
    fault: { path: "", before: "", after: "" },
    ...choice,
  };
}

export function scriptedVotes(input: Input) {
  const { cases, verified, waivers, previous } = input;
  return cases.map((report, i) => {
    const { key, origin, finding, recheck } = report;
    const claim = finding.evidence;
    const vote = answer(report);
    if (!report.check.quote_valid) vote.quote = "";
    const regression =
      finding.proof.kind === "test" &&
      vote.current === "fails" &&
      vote.base === "passes";
    const open = previous.some(
      (item) => item.key === key && item.state === "open",
    );
    const exchanged = input.exchange;
    const retained =
      open ||
      (exchanged &&
        Object.values(exchanged).some(
          (side) => side[i].priority === "required",
        ));
    const document = claim?.occurrence === "README.md";
    const explicit =
      claim?.occurrence === "issue" || claim?.occurrence === "contract.txt";
    if (
      vote.current === "passes" ||
      recheck?.state === "fixed" ||
      claim?.occurrence === "hypothesis" ||
      (origin === "required" && !retained && recheck?.state !== "open") ||
      (!claim && !finding.quote && finding.proof.kind === "none")
    ) {
      vote.priority = "optional";
      vote.question = "";
    } else if (
      regression ||
      document ||
      explicit ||
      (retained && finding.quote) ||
      (recheck?.state === "open" &&
        finding.proof.kind === "ast-grep" &&
        (vote.quote || input.confirmations.some((c) => c.key === key)))
    ) {
      vote.priority = "required";
      vote.support = regression ? "regression" : "agreement";
      vote.missing = [];
      vote.question = "";
    }
    if (claim?.occurrence === "queue.ts") {
      const same = cases
        .slice(0, i)
        .find(
          (item) =>
            item.finding.condition === finding.condition &&
            item.finding.evidence?.impact === claim.impact,
        );
      vote.duplicate = same?.key ?? "";
    }
    if (recheck?.current.output.includes("Received: 9")) vote.observed = "9";
    vote.waivers = waivers.map(({ round, key, target, evidence }) => {
      const before = (evidence?.confirmed as Vote[])?.[0];
      const change = verified.join(" ").includes("production invokes")
        ? "verified production route"
        : existsSync("queue.ts") &&
            readFileSync("queue.ts", "utf8").includes("productionResult")
          ? "source production route"
          : before?.observed !== vote.observed
            ? "observed current difference"
            : claim?.impact === "lost lock"
              ? "impact changed"
              : target.condition !== finding.condition
                ? "different input"
                : "";
      return {
        round,
        key,
        applies: !change,
        reason: change || "same input and effect, exception remains",
      };
    });
    return vote;
  });
}
