import { agreementConflict } from "./publish/pulls.ts";
import { invalidateWork } from "./launch/issue.ts";
import {
  listOf,
  type Prepared,
  type Restrictions,
  writeLaunch,
} from "./launch/state.ts";
import { objectOf } from "../../_lib/repository.ts";
import { type Result, stopped } from "./launch/recovery.ts";

export interface AgreementInput {
  issue_digest: string;
  verification: { body: string; base: string };
  title: string;
}
export const agree = (
  prepared: Prepared,
  { issue_digest: digest, verification, title }: AgreementInput,
  restrictions: Restrictions = {},
): Result => {
  const { launchPath, stored, launch } = prepared;
  const changed = digest !== launch.issue_digest;
  const previous = objectOf(stored.verification);
  const moved = previous && previous.base !== launch.base;
  const updated: Record<string, unknown> = {
    ...stored,
    ...restrictions,
    issue_digest: digest,
  };
  if (changed || moved)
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
  if (conflict) return stopped("agree", conflict);
  if (changed || moved || Object.keys(restrictions).length)
    writeLaunch(launchPath, updated);
  return {
    action: "agree",
    ok: true,
    issue: launch.issue,
    issue_digest: digest,
    changed,
    title,
    body: verification.body,
  };
};
