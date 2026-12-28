import { reviewedAt } from "./review/decisions.ts";
import { agreementConflict } from "./publish/pulls.ts";
import {
  invalidateWork,
  digestOf,
  openIssueOf,
  listOf,
  notPrepared,
  objectOf,
  type Problem,
  type Result,
  stopped,
  type WorktreeCall,
  writeLaunch,
  requirementsChanged,
} from "./launch-state.ts";

export const agree = (
  { worktree, restrictions }: WorktreeCall,
  expected?: string,
  verification?: unknown,
  confirmed?: Exclude<ReturnType<typeof openIssueOf>, Problem>,
): Result => {
  const stop = stopped.bind(null, "agree");

  const prepared = reviewedAt(worktree);
  if (prepared === null) return stop(notPrepared(worktree));
  const { launchPath, stored, launch } = prepared;
  const opened =
    confirmed ?? openIssueOf(launch.issue, launch.repository, worktree);
  if ("reason" in opened) return stop(opened);
  const { found } = opened;
  const digest = digestOf(found);
  if (expected && digest !== expected)
    return stop(
      requirementsChanged("Issue changed during agreement.", "agreement"),
    );
  const changed = digest !== launch.issue_digest;
  const previous = objectOf(stored.verification);
  const moved = previous && previous.base !== launch.base;
  const updated: Record<string, unknown> = {
    ...stored,
    ...restrictions,
    issue_digest: digest,
  };
  if (verification && (changed || moved))
    Object.assign(
      updated,
      invalidateWork(stored, moved ? "base" : "agreement", verification),
    );
  const after = listOf(stored, "reviews").length;
  if (changed && after)
    updated.agreement_changes = [
      ...listOf(stored, "agreement_changes"),
      {
        after,
        issue_digest: digest,
        rereads: listOf(stored, "rereads").length,
      },
    ];
  const conflict = !updated.no_publish && agreementConflict(prepared);
  if (conflict) return stop(conflict);
  if (changed || moved || Object.keys(restrictions ?? {}).length)
    writeLaunch(launchPath, updated);
  return {
    action: "agree",
    ok: true,
    issue: launch.issue,
    issue_digest: digest,
    changed,
    title: found.title,
    body: found.body,
  };
};
