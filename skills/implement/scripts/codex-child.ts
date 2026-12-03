/// <reference types="node" />
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChildOutcome, type ChildRun, runOnce } from "./claude-child.ts";
import { nonEmpty, objectOf, parseObject } from "./launch-state.ts";

const WRITES = `workspace-write`;
const READS = `read-only`;
export const NO_ROLLOUT = "no rollout found for thread id";

const setting = (key: string, value: string): string[] => ["-c", `${key}="${value}"`];

const commonOf = ({ model, effort }: ChildRun): string[] => [
  ...setting("approval_policy", "never"),
  ...setting("shell_environment_policy.inherit", "core"),
  ...(model === undefined ? [] : ["-m", model]),
  ...(effort === undefined ? [] : setting("model_reasoning_effort", effort)),
  "-",
];

export const codexArgv = (run: ChildRun, schemaFile: string | null): string[] => {
  const sandbox = run.schema === undefined ? WRITES : READS;
  const output = schemaFile === null ? [] : ["--output-schema", schemaFile];
  if (run.resume) {
    const subcommand = run.fork ? "fork" : "resume";
    return ["exec", subcommand, run.resume, "--json", ...output, ...setting("sandbox_mode", sandbox), ...commonOf(run)];
  }
  return ["exec", "--json", "-s", sandbox, "-C", run.cwd, ...output, ...commonOf(run)];
};

const eventsOf = (text: string): Record<string, unknown>[] =>
  text.split("\n").map(parseObject).filter((event): event is Record<string, unknown> => event !== null);

const threadIdOf = (event: Record<string, unknown>): string | null =>
  event.type === "thread.started" && nonEmpty(event.thread_id) ? event.thread_id : null;

export const USAGE_KEYS = ["input_tokens", "cached_input_tokens", "output_tokens"] as const;

export type Usage = Record<(typeof USAGE_KEYS)[number], number>;

const countOf = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

export const addUsage = (sum: Usage, value: unknown): Usage => {
  const usage = objectOf(value) ?? {};
  return Object.fromEntries(USAGE_KEYS.map((key) => [key, sum[key] + countOf(usage[key])])) as Usage;
};

export const NO_USAGE: Usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };

export const codexReplyOf = (stdout: string): Record<string, unknown> | string => {
  const events = eventsOf(stdout);
  const thread = events.map(threadIdOf).find((id) => id !== null);
  if (thread === undefined) return "codex exec printed no thread.started event with a thread_id.";
  const turns = events.filter((event) => event.type === "turn.completed");
  if (turns.length === 0) return "codex exec printed no turn.completed event.";
  const messages = events
    .filter((event) => event.type === "item.completed")
    .map((event) => objectOf(event.item))
    .filter((item) => item?.type === "agent_message");
  const text = messages[messages.length - 1]?.text;
  const result = typeof text === "string" ? text : "";
  return {
    session_id: thread,
    result,
    structured_output: parseObject(result),
    usage: turns.reduce<Usage>((sum, turn) => addUsage(sum, turn.usage), NO_USAGE),
  };
};

const sessionWatcher = (onSession: ((id: string) => void) | undefined) => {
  let pending = "";
  let seen = onSession === undefined;
  return (chunk: string) => {
    if (seen) return;
    pending += chunk;
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const event = parseObject(line);
      const id = event === null ? null : threadIdOf(event);
      if (id === null) continue;
      seen = true;
      onSession?.(id);
      return;
    }
  };
};

export const runCodexOnce = async (run: ChildRun): Promise<ChildOutcome> => {
  const dir = run.schema === undefined ? null : mkdtempSync(join(tmpdir(), `launch-codex-schema-`));
  const schemaFile = dir === null ? null : join(dir, "schema.json");
  try {
    if (schemaFile !== null) writeFileSync(schemaFile, JSON.stringify(run.schema));
    return await runOnce("codex", codexArgv(run, schemaFile), run, sessionWatcher(run.onSession));
  } finally {
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
  }
};
