import { agreedIssueOf } from "./issue.ts";
import { type Launch } from "./state.ts";
import { type Problem, retryRead } from "./recovery.ts";
import { type IssueText } from "../prompts.ts";
import { investigationsOf } from "../../../_lib/issue.ts";

export const agreedTextOf = (
  launch: Launch,
  worktree: string,
  purpose?: "start" | "inspect",
): IssueText | Problem => {
  const agreed = agreedIssueOf(launch, worktree, purpose);
  if (!("found" in agreed)) return agreed;
  const { title, body, comments } = agreed.found;
  if (typeof body !== "string")
    return {
      reason: "issue-unreadable",
      next: retryRead,
      detail: "Missing Issue body.",
    };
  if (purpose !== "start") return { title, body };
  if (!Array.isArray(comments))
    return {
      reason: "issue-unreadable",
      next: retryRead,
      detail: "Missing Issue comments.",
    };
  try {
    return {
      body,
      title,
      investigations: investigationsOf(title, body, comments),
    };
  } catch (error) {
    return {
      reason: "issue-unreadable",
      next: retryRead,
      detail: String(error),
    };
  }
};

export const issueChange = (
  launch: Launch,
  worktree: string,
): Problem | null => {
  const agreed = agreedTextOf(launch, worktree);
  return "reason" in agreed ? agreed : null;
};
