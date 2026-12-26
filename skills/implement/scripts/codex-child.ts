import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ChildOutcome,
  type ChildRun,
  runOnce,
  eventsOf,
  firstSession,
  readOnly,
} from "./child.ts";
import { addUsage, NO_USAGE } from "./usage.ts";
import { nonEmpty, objectOf, parseObject } from "./launch-state.ts";

export const codexArgv = (run: ChildRun, dir: string): string[] => {
  const { cwd, resume, fork, schema, model, effort } = run;
  const writable = !readOnly(run);
  const sandbox = writable ? "workspace-write" : "read-only";
  const argv = resume
    ? ["exec", "-C", cwd, fork ? "fork" : "resume", resume, "--json"]
    : ["exec", "--json", "-s", sandbox, "-C", cwd];
  const setting = (key: string, value: string) => {
    argv.push("-c", `${key}=${JSON.stringify(value)}`);
  };

  if (schema !== undefined)
    argv.push("--output-schema", join(dir, "schema.json"));
  if (resume) setting("sandbox_mode", sandbox);
  if (writable)
    setting(
      "shell_environment_policy.set.BUN_INSTALL_CACHE_DIR",
      join(dir, "bun-cache"),
    );
  setting("approval_policy", "never");
  setting("shell_environment_policy.inherit", "core");
  if (model !== undefined) argv.push("-m", model);
  if (effort !== undefined) setting("model_reasoning_effort", effort);
  argv.push("-");
  return argv;
};

const threadIdOf = (event: Record<string, unknown>): string | null =>
  event.type === "thread.started" && nonEmpty(event.thread_id)
    ? event.thread_id
    : null;

export function codexTurnOf({
  stdout,
  code,
  stderr,
}: Pick<ChildOutcome, "stdout" | "code" | "stderr">) {
  const events = eventsOf(stdout);
  const thread = firstSession(events, threadIdOf);
  const event = events.findLast((e) => e.type === "turn.completed");
  const message = events.findLast(
    (e) =>
      e.type === "item.completed" && objectOf(e.item)?.type === "agent_message",
  );
  const text = objectOf(message?.item)?.text;
  const result = typeof text === "string" ? text : "";

  let parsed;
  if (thread === undefined)
    parsed = "codex exec printed no thread.started event with a thread_id.";
  else if (!event) parsed = "codex exec printed no turn.completed event.";
  else
    parsed = {
      session_id: thread,
      result,
      structured_output: parseObject(result),
      usage: addUsage(NO_USAGE, event.usage),
    };
  return {
    event,
    parsed,
    sessionLost:
      code !== 0 && stderr.includes("no rollout found for thread id"),
    completedWithoutSession:
      thread === undefined && !!event && nonEmpty(result),
  };
}

export const runCodexOnce = async (run: ChildRun): Promise<ChildOutcome> => {
  const dir = createTempDir("launch-codex-schema-");
  try {
    if (run.schema !== undefined)
      writeFileSync(join(dir, "schema.json"), JSON.stringify(run.schema));
    if (!readOnly(run)) mkdirSync(join(dir, "bun-cache"));
    return await runOnce("codex", codexArgv(run, dir), run, {
      idOf: threadIdOf,
      noun: "thread id",
    });
  } finally {
    removeTempDir(dir);
  }
};

export const codexChild = {
  once: runCodexOnce,
  decode: codexTurnOf,
  command: "codex exec",
  newSession: undefined,
};
