import { randomUUID } from "node:crypto";
import { nonEmpty, listOf, objectOf, type Prepared, type Problem, writeLaunch } from "./launch-state.ts";
import { missingReply, currentHandoff, type Ask } from "./verification.ts";

export const parallelFields = (stored: Record<string, unknown>) =>
  stored.verification === undefined ? {} : { parallel_runs: stored.parallel_runs ?? null };

export const parallelRun = (prepared: Prepared, directory: string) => {
  const { stored, launchPath, launch } = prepared;
  const previous = listOf(stored, "parallel_runs");
  const started = Date.now();
  const run = { id: randomUUID(), attempt: previous.length + 1, started_at: new Date(started).toISOString(),
    base: launch.base, issue_digest: launch.issue_digest, agreement_generation: stored.agreement_generation };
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
  const checked = (elapsed: number, failure?: string) => {
    check_ms = elapsed;
    timeout = failure;
  };
  const turns: { stage: string; dir: string; reason: string; elapsed_ms: number }[] = [];
  const track = (ask: Ask): Ask => async (dir, prompt, stage) => {
    const start = Date.now();
    const reply = await ask(dir, prompt, stage);
    const reason = typeof reply === "string" ? "launch" : "detail" in reply ? reply.reason :
      missingReply(nonEmpty(reply.result), nonEmpty(reply.session_id)) ?? "answered";
    turns.push({ stage, dir, reason, elapsed_ms: Date.now() - start });
    return reply;
  };
  const verified = (problem: Problem | null) => {
    const record = objectOf(stored.verification);
    const last = turns.at(-1);
    const absent = last && last.reason !== "answered";
    const checkpoint = objectOf(record?.history)?.phase ?? "none";
    save({ verification: {
      stage: timeout ? "execution" : last?.stage ?? checkpoint, turns, checkpoint, check_ms,
      elapsed_ms: Date.now() - started, worker_ms: turns.reduce((total, turn) => total + turn.elapsed_ms, 0),
      reason: timeout ?? (absent ? last.reason : problem?.reason ?? "accepted"),
      problem, reused: !problem && !last, unsubmitted: absent ? last.dir : undefined,
      recovery: problem ? problem.next?.instruction ?? "検証の停止原因を解消して同じ段階から再開する。" : undefined,
    } });
  };
  const implemented = (reason: string, worker_ms: number, detail?: string, partial?: string | null) => {
    save({ implementation: {
      stage: "implement", dir: directory, reason, detail, worker_ms, elapsed_ms: Date.now() - started,
      checkpoint: detail ? "unsubmitted" : "submitted", partial,
      recovery: detail ? "実装担当の停止原因を解消し、部分作業を確認して完了回答を提出する。" : undefined,
    } });
  };
  return { start: () => save({}), track, checked, verified, implemented };
};
