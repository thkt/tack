import { randomUUID } from "node:crypto";
import { treeHash } from "../../_lib/gate_record.ts";
import {
  guide,
  lastOf,
  sha256,
  nonEmpty,
  listOf,
  objectOf,
  type Prepared,
  type Problem,
  writeLaunch,
} from "./launch-state.ts";
import { missingReply, currentHandoff, type Ask } from "./verification.ts";

export function parallelTiming(stored: Record<string, unknown>) {
  return listOf(stored, "parallel_runs").map((entry) => {
    const attempt = objectOf(entry);
    const implementation = objectOf(attempt?.implementation);
    const verification = objectOf(attempt?.verification);
    const a = implementation?.elapsed_ms,
      b = verification?.elapsed_ms;
    const known =
      typeof a === "number" &&
      Number.isFinite(a) &&
      a >= 0 &&
      typeof b === "number" &&
      Number.isFinite(b) &&
      b >= 0;
    return {
      attempt: typeof attempt?.attempt === "number" ? attempt.attempt : null,
      elapsed_ms: known ? Math.max(a, b) : null,
      combined_ms: known ? a + b : null,
      implementation_wait_ms: known ? Math.max(0, b - a) : null,
      verification_wait_ms: known ? Math.max(0, a - b) : null,
      implementation_reused:
        typeof implementation?.reason === "string"
          ? implementation.reason === "reused"
          : null,
      verification_reused:
        typeof verification?.reused === "boolean" ? verification.reused : null,
    };
  });
}

export const parallelFields = (stored: Record<string, unknown>) =>
  stored.verification === undefined
    ? {}
    : { parallel_runs: stored.parallel_runs ?? null };

export const resumeTree = (
  { stored, gate }: Prepared,
  directory: string,
  confirmation?: string,
): Problem | string | undefined => {
  const work = objectOf(stored.implement);
  const previous = lastOf(stored, "parallel_runs");
  const prior = objectOf(previous?.implementation);
  const interrupted = previous && !prior && work?.dir === directory;
  const partial = prior?.dir === directory ? prior.partial : work?.partial;
  const tree =
    work?.dir === directory &&
    !stored.pending_implementation &&
    (interrupted || nonEmpty(partial))
      ? treeHash(directory)
      : undefined;
  const changed = tree !== undefined && (!tree || tree !== partial);
  const id =
    changed && tree && (interrupted || prior?.reason === "check-environment")
      ? sha256(JSON.stringify([gate.root, stored, tree]))
      : undefined;
  if (confirmation)
    return confirmation === id && tree
      ? tree
      : {
          reason: "confirmation-mismatch",
          detail:
            "The implementation or its handoff changed. Inspect it again.",
        };
  if (!changed) return;
  const detail = "Unsubmitted implementation changed in " + directory;
  if (!id) return { reason: "verification-failed", detail };
  const cause = interrupted
    ? "実装の終了記録がありません。"
    : "検査環境の復旧後に変更があります。";
  return {
    reason: "verification-failed",
    detail: detail + " (" + tree + ")",
    next: guide(
      "ask",
      cause +
        "変更者は不明です。作業を保全し、差分を確認して人がこの版での続行を選んだ場合だけ再開してください。外部編集の場合は退避後に元の版に戻すか、人がやり直しを選んだ場合だけ fresh を使ってください。",
      ["resume", gate.root, "--resume-partial", id],
    ),
  };
};

export const parallelRun = (
  prepared: Prepared,
  directory: string,
  confirmedTree?: string,
) => {
  const { stored, launchPath, launch } = prepared;
  const previous = listOf(stored, "parallel_runs");
  const started = Date.now();
  const run = {
    confirmed_tree: confirmedTree,
    id: randomUUID(),
    attempt: previous.length + 1,
    started_at: new Date(started).toISOString(),
    base: launch.base,
    issue_digest: launch.issue_digest,
    agreement_generation: stored.agreement_generation,
  };
  const save = (fields: Record<string, unknown>) => {
    const current = currentHandoff(prepared);
    if (!current) return false;
    Object.assign(run, fields);
    const parallel_runs = [...previous, { ...run }];
    writeLaunch(launchPath, { ...current, parallel_runs });
    stored.parallel_runs = parallel_runs;
    return true;
  };
  let check_ms: number | undefined;
  let timeout: string | undefined;
  let checkStage = "execution";
  const checked = (elapsed: number, failure?: string, stage = "execution") => {
    checkStage = stage;
    check_ms = (check_ms ?? 0) + elapsed;
    timeout = failure;
  };
  const turns: {
    stage: string;
    dir: string;
    reason: string;
    elapsed_ms: number;
  }[] = [];
  const track =
    (ask: Ask): Ask =>
    async (dir, prompt, stage) => {
      const start = Date.now();
      const reply = await ask(dir, prompt, stage);
      const reason =
        typeof reply === "string"
          ? "launch"
          : "detail" in reply
            ? reply.reason
            : (missingReply(
                nonEmpty(reply.result),
                nonEmpty(reply.session_id),
              ) ?? "answered");
      turns.push({ stage, dir, reason, elapsed_ms: Date.now() - start });
      return reply;
    };
  const verified = (problem: Problem | null) => {
    const record = objectOf(stored.verification);
    const last = turns.at(-1);
    const absent = last && last.reason !== "answered";
    const checkpoint = objectOf(record?.history)?.phase ?? "none";
    save({
      verification: {
        stage: timeout ? checkStage : (last?.stage ?? checkpoint),
        turns,
        checkpoint,
        check_ms,
        elapsed_ms: Date.now() - started,
        worker_ms: turns.reduce((total, turn) => total + turn.elapsed_ms, 0),
        reason:
          timeout ?? (absent ? last.reason : (problem?.reason ?? "accepted")),
        condition: problem?.condition,
        problem,
        reused: !problem && !last,
        unsubmitted: absent ? last.dir : undefined,
        recovery: problem
          ? (problem.next?.instruction ??
            "検証の停止原因を解消して同じ段階から再開する。")
          : undefined,
      },
    });
  };
  const implemented = (
    reason: string,
    worker_ms: number,
    detail?: string,
    partial?: string | null,
    condition?: import("./preflight.ts").Condition,
  ) => {
    save({
      implementation: {
        stage: "implement",
        dir: directory,
        reason,
        detail,
        condition,
        worker_ms,
        elapsed_ms: Date.now() - started,
        checkpoint: detail ? "unsubmitted" : "submitted",
        partial,
        recovery: detail
          ? "実装担当の停止原因を解消し、部分作業を確認して完了回答を提出する。"
          : undefined,
      },
    });
  };
  return { start: () => save({}), track, checked, verified, implemented };
};
