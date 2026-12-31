import type { IssueText } from "../prompts.ts";
import {
  investigationsOf,
  openDraftOf,
  viewIssue,
  type ViewedIssue,
} from "../../../_lib/issue.ts";
import {
  BRANCH_NAME,
  fixAccess,
  nonEmpty,
  objectOf,
  repositoryInfoOf,
} from "../../../_lib/repository.ts";
import {
  type Launch,
  listOf,
  writeLaunch,
  sha256,
  appliedImplementation,
  preparedAt,
  finishedSessionOf,
} from "./state.ts";
import {
  guide,
  type Problem,
  requirementsChanged,
  retryRead,
} from "./recovery.ts";

export const openIssueOf = (
  issue: number,
  repository: string,
  repo: string,
): { found: ViewedIssue; type: string } | Problem => {
  const found = viewIssue(issue, repository, repo, "start");
  if (typeof found === "string")
    return { reason: "issue-unreadable", next: retryRead, detail: found };
  const draft = openDraftOf(issue, found);
  if (!("reason" in draft)) return { found, type: draft.type };
  const condition =
    draft.reason === "issue-not-open" ? "issue-reopen" : "issue-edit";
  return { ...draft, next: guide("ask", condition) };
};

export const digestOf = ({
  title,
  body,
  state,
}: Record<string, unknown>): string =>
  sha256(JSON.stringify([title, body, state]));

const verificationDirs = (record: Record<string, unknown>): string[] => {
  const history = objectOf(record.history);
  if (history) return [objectOf(history.original)?.dir].filter(nonEmpty);
  return listOf(record, "rejectedDrafts")
    .map((reply) => objectOf(reply)?.dir)
    .filter(nonEmpty);
};

const invalidatedVerificationDirs = (stored: Record<string, unknown>) => {
  const record = objectOf(stored.verification);
  const dirs = listOf(stored, "invalidated_verification_dirs").filter(nonEmpty);
  if (record) dirs.push(...verificationDirs(record));
  return dirs;
};

export const invalidateWork = (
  stored: Record<string, unknown>,
  reason: "agreement" | "base",
  verification: unknown,
) => {
  const prior = objectOf(stored.verification);
  const unfinished = finishedSessionOf(stored) === null;
  const applied = appliedImplementation(stored);
  const history = {
    reason,
    base: prior?.base ?? stored.base,
    issue_digest: stored.issue_digest,
    agreement_generation: stored.agreement_generation,
    implement: stored.implement,
    verification: prior,
    integration: stored.integration,
    ...(Array.isArray(stored.attempts) ? { attempts: stored.attempts } : {}),
  };
  return {
    verification,
    attempts: undefined,
    invalidated_verification_dirs: invalidatedVerificationDirs(stored),
    invalidated_work: [...listOf(stored, "invalidated_work"), history],
    agreement_generation: Number(stored.agreement_generation ?? 0) + 1,
    previous_implementation: applied.tree,
    previous_implementation_base: applied.base,
    ...(unfinished
      ? {
          implement: undefined,
          pending_implementation: undefined,
          delivered_implementation: undefined,
        }
      : {}),
  };
};

export const agreedIssueOf = (
  { issue, repository, issue_digest, base }: Launch,
  worktree: string,
  purpose?: "start" | "inspect",
): { found: ViewedIssue } | Problem => {
  const found = viewIssue(
    issue,
    repository,
    worktree,
    purpose === "start" ? purpose : undefined,
  );
  if (typeof found === "string")
    return { reason: "issue-unreadable", next: retryRead, detail: found };
  if (digestOf(found) === issue_digest) return { found };
  const detail = `The title, body, or state of Issue #${issue} of ${repository} changed after the agreed version was recorded.`;
  const prepared = purpose === "inspect" ? null : preparedAt(worktree);
  if (
    prepared?.launch.base !== base ||
    prepared.launch.issue_digest !== issue_digest
  )
    return requirementsChanged(detail, "execution");
  const { stored, launchPath } = prepared;
  const record = objectOf(stored.verification);
  const changes =
    record && !record.invalidated_digest
      ? invalidateWork(stored, "agreement", {
          base,
          invalidated_digest: issue_digest,
        })
      : null;
  if (changes) writeLaunch(launchPath, { ...stored, ...changes });
  const dirs =
    changes?.invalidated_verification_dirs ??
    invalidatedVerificationDirs(stored);
  const suffix = dirs.length
    ? "\nInvalidated verification directories:\n" + dirs.join("\n")
    : "";
  return requirementsChanged(detail + suffix, "execution");
};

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

const PUSH_PERMISSIONS = ["ADMIN", "MAINTAIN", "WRITE"];

export const repositoryTargetOf = (
  repository: string,
  repo: string,
  write = false,
): { defaultBranch: string } | Problem => {
  const info = repositoryInfoOf(repository, repo);
  if ("reason" in info) return info;
  const { viewerPermission, defaultBranch } = info;
  if (
    write &&
    (typeof viewerPermission !== "string" ||
      !PUSH_PERMISSIONS.includes(viewerPermission))
  ) {
    const permission =
      typeof viewerPermission === "string" && viewerPermission !== ""
        ? viewerPermission
        : "unknown";
    return {
      reason: "no-permission",
      next: fixAccess,
      detail: `The permission of the gh user on ${repository} is ${permission}, which cannot push.`,
    };
  }
  if (typeof defaultBranch === "string" && BRANCH_NAME.test(defaultBranch))
    return { defaultBranch };
  return {
    reason: "repo-unreadable",
    next: fixAccess,
    detail: `gh returned no default branch name for the repository ${repository}: ${info.output}`,
  };
};
