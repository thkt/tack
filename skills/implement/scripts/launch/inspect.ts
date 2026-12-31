import {
  unresolvedOf,
  decisionFields,
  currentReviewOf,
} from "../review/history.ts";
import { stageTimingOf } from "../timing.ts";
import { usageOf, runProgress, runsOf } from "../usage.ts";
import { join } from "node:path";
import { git, LAUNCH_FILE } from "../../../_lib/gate.ts";
import { chosenProviderOf, recordedProviderOf } from "../child/provider.ts";
import {
  gateAt,
  lastOf,
  listOf,
  notPrepared,
  type WorktreeCall,
  type Prepared,
} from "./state.ts";
import { objectOf } from "../../../_lib/repository.ts";
import { type Result, stopped } from "./recovery.ts";
import { passedCheckFor } from "../check.ts";
import { captureScriptOf } from "../capture/capture.ts";
import { reviewedAt } from "../review/decisions.ts";
import { effective } from "../review/findings.ts";

const launchFileOf = (worktree: string): string | null => {
  const gate = gateAt(worktree);
  return gate === null ? null : join(gate.dir, LAUNCH_FILE);
};

function reportsOf(stored: Record<string, unknown>) {
  return [
    stored.implement,
    ...listOf(stored, "repairs"),
    ...listOf(stored, "rereads"),
    ...listOf(stored, "continues"),
  ]
    .flatMap((record) => {
      const { reply, at } = objectOf(record) ?? {};
      return typeof reply === "string" && reply
        ? [{ reply, at: typeof at === "string" ? at : "" }]
        : [];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
}

function viewOf(worktree: string, prepared: Prepared | null) {
  const stored = prepared?.stored ?? {};
  const current = currentReviewOf(stored);
  const reports = reportsOf(stored);
  const fields = {
    ...decisionFields(worktree, stored, current),
    report: reports.at(-1)?.reply ?? null,
  };
  return { prepared, stored, current, fields, reports };
}

export const inspect = (
  { worktree, runId }: WorktreeCall,
  detailed = true,
  { prepared, stored, current, fields, reports } = viewOf(
    worktree,
    reviewedAt(worktree),
  ),
): Result => {
  if (!prepared) return stopped("inspect", notPrepared(worktree));
  const { launch, launchPath } = prepared;
  const summary = unresolvedOf(stored, current);
  if ("reason" in summary)
    return stopped("inspect", summary, { reviews: stored.reviews });
  const reviews = listOf(stored, "reviews");
  const last = objectOf(reviews.at(-1));
  const check = lastOf(stored, "checks");
  const usage = usageOf(prepared.gate.dir, detailed);
  return {
    action: "inspect",
    ok: true,
    launch_file: launchPath,
    repository: launch.repository,
    issue: launch.issue,
    branch: launch.branch,
    base: launch.base,
    worktree: prepared.gate.root,
    head: git(["rev-parse", "HEAD"], prepared.gate.root),
    last_publication: objectOf(stored.publication),
    verified: {
      self: objectOf(last?.self)?.verified ?? null,
      independent: objectOf(last?.independent)?.verified ?? null,
    },
    ...(last?.evidence || last?.decisions
      ? { required: current?.required ?? effective(last).required }
      : {}),
    ...summary,
    ...fields,
    review_output_tokens: usage.review_output_tokens,
    ...(detailed
      ? {
          report_history: reports,
          reviews: stored.reviews ?? null,
          attempts: stored.attempts ?? null,
          ...runsOf(prepared.gate.dir, runId),
          usage_history: usage.usage_history,
          ...stageTimingOf(prepared.gate.dir),
        }
      : {
          provider: recordedProviderOf(stored),
          last_attempt: lastOf(stored, "attempts"),
        }),
    last_check: check,
    last_capture: lastOf(stored, "captures"),
    review_check: passedCheckFor(check, current?.tree, launch.required_scripts)
      ? "passed"
      : null,
    check_required: launch.check_required ?? false,
    no_publish: launch.no_publish ?? false,
    capture_script: captureScriptOf(prepared),
    verdicts: reviews.map((review) => objectOf(review)?.verdict ?? null),
  };
};

export const runFields = (
  call: WorktreeCall,
  prepared = reviewedAt(call.worktree),
  progress?: ReturnType<typeof runProgress>,
): Record<string, unknown> => {
  const view = viewOf(call.worktree, prepared);
  const { stored, current, fields } = view;
  return {
    verdict: current?.verdict ?? null,
    required: current?.required ?? [],
    ...fields,
    ...(progress && { summarize: () => inspect(call, false, view) }),
    rounds: listOf(stored, "reviews").length,
    ...(progress ??
      runProgress(
        recordedProviderOf(stored) ?? chosenProviderOf(call.provider),
      )),
    ...(prepared && { attempts: stored.attempts ?? null }),
    launch_file: prepared?.launchPath ?? launchFileOf(call.worktree),
  };
};
