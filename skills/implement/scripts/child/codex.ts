import { createTempDir, removeTempDir } from "../../../_lib/sweep-temp-dirs.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ChildOutcome,
  type ChildRun,
  runOnce,
  lostSession,
  eventsOf,
  firstSession,
  readOnly,
} from "./session.ts";
import { addUsage, NO_USAGE } from "../usage.ts";
import { nonEmpty, objectOf, parseObject } from "../../../_lib/repository.ts";

async function runCodexOnce(run: ChildRun): Promise<ChildOutcome> {
  using scope = new DisposableStack();
  const dir = scope.adopt(createTempDir("launch-codex-schema-"), removeTempDir);
  const { cwd, resume, fork, schema, model, effort } = run;
  const writable = !readOnly(run);
  const sandbox = writable ? "workspace-write" : "read-only";
  const argv = resume
    ? ["exec", "-C", cwd, fork ? "fork" : "resume", resume, "--json"]
    : ["exec", "--json", "-s", sandbox, "-C", cwd];
  const setting = (key: string, value: string) => {
    argv.push("-c", `${key}=${JSON.stringify(value)}`);
  };

  if (schema !== undefined) {
    const path = join(dir, "schema.json");
    writeFileSync(path, JSON.stringify(schema));
    argv.push("--output-schema", path);
  }
  if (resume) setting("sandbox_mode", sandbox);
  if (writable) {
    const cache = join(dir, "bun-cache");
    mkdirSync(cache);
    setting("shell_environment_policy.set.BUN_INSTALL_CACHE_DIR", cache);
  }
  setting("approval_policy", "never");
  setting("shell_environment_policy.inherit", "core");
  if (model !== undefined) argv.push("-m", model);
  if (effort !== undefined) setting("model_reasoning_effort", effort);
  argv.push("-");
  return await runOnce("codex", argv, run, {
    idOf: threadIdOf,
    noun: "thread id",
  });
}

const threadIdOf = (event: Record<string, unknown>): string | null =>
  event.type === "thread.started" && nonEmpty(event.thread_id)
    ? event.thread_id
    : null;

function codexTurnOf(outcome: ChildOutcome, { resume }: ChildRun) {
  const events = eventsOf(outcome);
  const thread = firstSession(events, threadIdOf);
  const end = events.findLastIndex((e) => e.type === "turn.completed");
  const event = events[end];
  const result = event ? messageOf(events, end) : "";
  return {
    event,
    sessionLost: lostSession(
      outcome,
      resume,
      `no rollout found for thread id ${resume}`,
    ),
    completedWithoutSession: thread === undefined && nonEmpty(result),
    parsed: replyOf(thread, event, result),
  };
}

function replyOf(
  thread: string | undefined,
  event: Record<string, unknown> | undefined,
  result: string,
) {
  if (!thread)
    return "codex exec printed no thread.started event with a thread_id.";
  if (!event) return "codex exec printed no turn.completed event.";
  return {
    session_id: thread,
    result,
    structured_output: parseObject(result),
    usage: addUsage(NO_USAGE, event.usage),
  };
}

function messageOf(events: Record<string, unknown>[], end: number) {
  const last = events.findLast(({ type, item }, index) => {
    if (index >= end) return false;
    if (type === "item.completed")
      return objectOf(item)?.type === "agent_message";
    return (
      type === "turn.started" ||
      type === "turn.completed" ||
      type === "turn.failed"
    );
  });
  const text = last?.type === "item.completed" && objectOf(last.item)?.text;
  return typeof text === "string" ? text : "";
}

export const codexChild = {
  once: runCodexOnce,
  decode: codexTurnOf,
  command: "codex exec",
  newSession: undefined,
};
