/// <reference types="node" />
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ChildOutcome, type ChildRun, runOnce } from "./claude-child.ts";
import { nonEmpty, objectOf, parseObject } from "./launch-state.ts";

const WRITES = `workspace-write`;
const READS = `read-only`;
export const NO_ROLLOUT = "no rollout found for thread id";

const setting = (key: string, value: string): string[] => [
  "-c",
  `${key}=${JSON.stringify(value)}`,
];

const commonOf = ({ model, effort }: ChildRun): string[] => [
  ...setting("approval_policy", "never"),
  ...setting("shell_environment_policy.inherit", "core"),
  ...(model === undefined ? [] : ["-m", model]),
  ...(effort === undefined ? [] : setting("model_reasoning_effort", effort)),
  "-",
];

export const codexArgv = (run: ChildRun, dir: string): string[] => {
  const sandbox = run.schema === undefined || run.writeReport ? WRITES : READS;
  const output =
    run.schema === undefined
      ? []
      : ["--output-schema", join(dir, "schema.json")];
  const common = [
    ...(sandbox === WRITES
      ? setting(
          "shell_environment_policy.set.BUN_INSTALL_CACHE_DIR",
          join(dir, "bun-cache"),
        )
      : []),
    ...commonOf(run),
  ];
  if (run.resume) {
    const subcommand = run.fork ? "fork" : "resume";
    return [
      "exec",
      "-C",
      run.cwd,
      subcommand,
      run.resume,
      "--json",
      ...output,
      ...setting("sandbox_mode", sandbox),
      ...common,
    ];
  }
  return ["exec", "--json", "-s", sandbox, "-C", run.cwd, ...output, ...common];
};

export const eventsOf = (text: string): Record<string, unknown>[] =>
  text
    .split("\n")
    .map(parseObject)
    .filter((event): event is Record<string, unknown> => event !== null);

const threadIdOf = (event: Record<string, unknown>): string | null =>
  event.type === "thread.started" && nonEmpty(event.thread_id)
    ? event.thread_id
    : null;

const USAGE_KEYS = [
  "input_tokens",
  "cached_input_tokens",
  "output_tokens",
] as const;

export type Usage = Record<(typeof USAGE_KEYS)[number], number>;

export const countOf = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

export const NO_USAGE: Usage = {
  input_tokens: 0,
  cached_input_tokens: 0,
  output_tokens: 0,
};

const combineUsage = (
  baseline: Usage,
  value: unknown,
  combine: (prior: number, current: number) => number,
): Usage => {
  const usage = objectOf(value);
  return Object.fromEntries(
    USAGE_KEYS.map((key) => [
      key,
      combine(baseline[key], countOf(usage?.[key])),
    ]),
  ) as Usage;
};

export const addUsage = (sum: Usage, value: unknown) =>
  combineUsage(sum, value, (a, b) => a + b);

export const maxUsage = (kept: Usage, value: unknown) =>
  combineUsage(kept, value, Math.max);

export const usageSince = (total: unknown, baseline: Usage) =>
  combineUsage(baseline, total, (a, b) => Math.max(0, b - a));

export const codexMessage = (events: Record<string, unknown>[]) => {
  const message = events.findLast(
    (event) =>
      event.type === "item.completed" &&
      objectOf(event.item)?.type === "agent_message",
  );
  const text = objectOf(message?.item)?.text;
  return typeof text === "string" ? text : "";
};

export const codexReplyOf = (
  stdout: string | Record<string, unknown>[],
): Record<string, unknown> | string => {
  const events = typeof stdout === "string" ? eventsOf(stdout) : stdout;
  const thread = events
    .values()
    .map(threadIdOf)
    .find((id) => id !== null);
  if (thread === undefined)
    return "codex exec printed no thread.started event with a thread_id.";
  const turn = events.findLast((event) => event.type === "turn.completed");
  if (!turn) return "codex exec printed no turn.completed event.";
  const result = codexMessage(events);
  return {
    session_id: thread,
    result,
    structured_output: parseObject(result),
    usage: addUsage(NO_USAGE, turn.usage),
  };
};

export const runCodexOnce = async (run: ChildRun): Promise<ChildOutcome> => {
  const dir = createTempDir("launch-codex-schema-");
  try {
    if (run.schema !== undefined)
      writeFileSync(join(dir, "schema.json"), JSON.stringify(run.schema));
    if (run.schema === undefined || run.writeReport)
      mkdirSync(join(dir, "bun-cache"));
    return await runOnce("codex", codexArgv(run, dir), run, {
      idOf: threadIdOf,
      noun: "thread id",
    });
  } finally {
    removeTempDir(dir);
  }
};
