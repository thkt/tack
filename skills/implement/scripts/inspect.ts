import {
  unresolvedOf,
  decisionFields,
  currentReviewOf,
} from "./review/history.ts";
import { stageTimingOf } from "./timing.ts";
import { parallelTiming } from "./verification/parallel.ts";
import { usageOf, runProgress, runsOf } from "./usage.ts";
import { join } from "node:path";
import { git, LAUNCH_FILE } from "../../_lib/gate.ts";
import { chosenProviderOf, recordedProviderOf } from "./child/provider.ts";
import {
  gateAt,
  lastOf,
  listOf,
  notPrepared,
  type WorktreeCall,
  type Prepared,
} from "./launch/state.ts";
import { objectOf } from "../../_lib/repository.ts";
import { type Result, stopped } from "./launch/recovery.ts";
import { type Report as WorkReport, reportOf } from "./prompts.ts";
import { passedCheckFor } from "./check.ts";
import { captureScriptOf } from "./capture/capture.ts";
import { effective, reviewedAt } from "./review/decisions.ts";

const launchFileOf = (worktree: string): string | null => {
  const gate = gateAt(worktree);
  return gate === null ? null : join(gate.dir, LAUNCH_FILE);
};

interface SavedReply {
  reply: string;
  at: string;
  report: WorkReport | null;
}

function lastReplyOf(stored: Record<string, unknown>): SavedReply | null {
  let latest: SavedReply | null = null;
  for (const record of [
    stored.implement,
    ...listOf(stored, "repairs"),
    ...listOf(stored, "rereads"),
    ...listOf(stored, "continues"),
  ]) {
    const { reply, at, report } = objectOf(record) ?? {};
    const time = typeof at === "string" ? at : "";
    if (typeof reply !== "string" || (latest && time < latest.at)) continue;
    const structured = reportOf(report);
    if (reply || structured) latest = { reply, at: time, report: structured };
  }
  return latest;
}

function viewOf(worktree: string, prepared: Prepared | null) {
  const stored = prepared?.stored ?? {};
  const current = currentReviewOf(stored);
  const reply = lastReplyOf(stored);
  const fields = {
    ...decisionFields(worktree, stored, current),
    report: reportFieldOf(reply),
  };
  return { prepared, stored, current, fields, latest: reply?.reply ?? null };
}

export const inspect = (
  { worktree, runId }: WorktreeCall,
  detailed = true,
  { prepared, stored, current, fields, latest } = viewOf(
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
    implement_reply: objectOf(stored.implement)?.reply ?? null,
    latest_reply: latest,
    review_output_tokens: usage.review_output_tokens,
    ...(detailed
      ? {
          reviews: stored.reviews ?? null,
          parallel_runs: stored.parallel_runs ?? null,
          parallel_timing: parallelTiming(stored),
          ...runsOf(prepared.gate.dir, runId),
          usage_history: usage.usage_history,
          ...stageTimingOf(prepared.gate.dir),
        }
      : {
          provider: recordedProviderOf(stored),
          last_parallel: lastOf(stored, "parallel_runs"),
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

const reportFieldOf = (
  entry: SavedReply | null,
): Record<string, string> | null => {
  if (entry === null) return null;
  const { reply, report } = entry;
  return report === null
    ? { reply }
    : {
        cannot_reach: report.cannot_reach,
        better_approach: report.better_approach,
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
    ...(prepared && { parallel_runs: stored.parallel_runs ?? null }),
    launch_file: prepared?.launchPath ?? launchFileOf(call.worktree),
  };
};
