import { existsSync, readFileSync } from "node:fs";
import {
  verdictChange,
  type Report,
  type Vote,
} from "../../../scripts/review/evidence.ts";
import type { reviewReferences } from "../../../scripts/review/decisions.ts";

interface TokenizedReport extends Report {
  token: string;
}

interface Input {
  lines: string[];
  cases: TokenizedReport[];
  waivers: ReturnType<typeof reviewReferences>["waivers"];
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
  const { key, token, finding } = report;
  const judgment = choice.judgment ?? "human-decision";
  return {
    key,
    token,
    verification: "Compared implementation with reported condition",
    occurrence: finding.evidence?.occurrence || "input",
    observed: finding.evidence?.observed || "missing",
    expected: finding.evidence?.expected || "documented",
    impact: finding.evidence?.impact || "no guidance",
    quote: finding.quote,
    judgment,
    missing: judgment === "human-decision" ? ["expected behavior"] : [],
    question:
      judgment === "human-decision" ? "Which expected behavior applies?" : "",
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
      report.check.current?.verdict === "fails" &&
      report.check.base?.verdict === "passes";
    const open = previous.some(
      (item) => item.key === key && item.state === "open",
    );
    const document = claim?.occurrence === "README.md";
    const explicit =
      claim?.occurrence === "issue" || claim?.occurrence === "contract.txt";
    if (
      report.check.current?.verdict === "passes" ||
      recheck?.state === "fixed" ||
      claim?.occurrence === "hypothesis" ||
      (origin === "required" && !open && recheck?.state !== "open") ||
      (!claim && !finding.quote && finding.proof.kind === "none")
    ) {
      vote.judgment = "optional";
    } else if (
      regression ||
      document ||
      explicit ||
      (open && finding.quote) ||
      (recheck?.state === "open" &&
        finding.proof.kind === "ast-grep" &&
        (vote.quote || input.confirmations.some((c) => c.key === key)))
    ) {
      vote.judgment = regression ? "regression" : "agreement";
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
    for (const { round, key, target, evidence } of waivers) {
      if (verdictChange(target, report.check)) continue;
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
      if (change) vote.verification += " " + change;
      else {
        vote.waivers = [
          { round, key, reason: "same input and effect, exception remains" },
        ];
        break;
      }
    }
    return vote;
  });
}
