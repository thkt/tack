import type { StepAction } from "./workflow.ts";
import { StageTiming } from "./stage-timing.ts";
import type { ChildRun, ChildTurn } from "./child/session.ts";
import { readJson } from "../../_lib/gate_record.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  closeSync,
  fstatSync,
  openSync,
  readSync,
  readdirSync,
  appendFileSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  SIDES,
  type Result,
  type Problem,
  countsTokens,
  writeLaunch,
  isProvider,
  listOf,
  logRows,
  type Provider,
  type Side,
  objectOf,
  parseObject,
} from "./launch-state.ts";

export type Usage = typeof NO_USAGE;

export const countOf = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

export const NO_USAGE = {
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
  const tokens = (key: keyof Usage) =>
    combine(baseline[key], countOf(usage?.[key]));
  return {
    input_tokens: tokens("input_tokens"),
    cached_input_tokens: tokens("cached_input_tokens"),
    output_tokens: tokens("output_tokens"),
  };
};

export const addUsage = (sum: Usage, value: unknown) =>
  combineUsage(sum, value, (a, b) => a + b);

export const maxUsage = (kept: Usage, value: unknown) =>
  combineUsage(kept, value, Math.max);

export const usageSince = (total: unknown, baseline: Usage) =>
  combineUsage(baseline, total, (a, b) => Math.max(0, b - a));

export const stepUsage = new AsyncLocalStorage<Charges>();

const LIMIT = 150_000;
const fileOf = (root: string) => join(root, "usage.jsonl");

export interface Phase {
  action:
    "verification" | "implement" | "review" | "repair" | "continue" | "reread";
  round: number;
  side?: Side;
  role?: string;
  prompt_bytes?: number;
}

const measured = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;

const warn = (error: unknown) =>
  process.stderr.write(JSON.stringify({ warning: String(error) }) + "\n");

const historyOf = (path: string) => {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  } catch (error) {
    warn(error);
    return "";
  }
};

const initialUsage = () => ({
  sessions: new Map<string, number>(),
  reviewing: false,
  total: null as number | null,
});

function accumulate(
  state: ReturnType<typeof initialUsage>,
  text: string,
  includeHistory: boolean,
) {
  const { sessions } = state;
  const usage_history = [];
  for (const row of logRows(text)) {
    if (!row) continue;
    const { provider, action, round, side, session_id, duration_ms, cost_usd } =
      row;
    if (action === "review") state.reviewing = true;
    let output_tokens = measured(row.output_tokens);
    if (
      typeof provider === "string" &&
      countsTokens(provider) &&
      output_tokens !== null &&
      typeof session_id === "string"
    ) {
      const key = `${provider}:${session_id}`;
      const prior = Math.max(
        sessions.get(key) ?? 0,
        measured(row.baseline) ?? 0,
      );
      sessions.set(key, Math.max(prior, output_tokens));
      output_tokens = Math.max(0, output_tokens - prior);
    }
    if (state.reviewing && output_tokens !== null)
      state.total = (state.total ?? 0) + output_tokens;
    if (includeHistory)
      usage_history.push({
        provider,
        action,
        round,
        side,
        role: row.role,
        prompt_bytes: row.prompt_bytes,
        input_tokens: row.input_tokens,
        cached_input_tokens: row.cached_input_tokens,
        duration_ms,
        cost_usd,
        output_tokens,
      });
  }
  return { usage_history, review_output_tokens: state.total };
}

export const usageOf = (root: string, includeHistory = true) =>
  accumulate(initialUsage(), historyOf(fileOf(root)), includeHistory);

export function reviewTotalReader() {
  let previous = "";
  let state = initialUsage();
  return (root: string) => {
    const text = historyOf(fileOf(root));
    if (text === previous) return state.total;
    if (!previous.endsWith("\n") || !text.startsWith(previous)) {
      state = initialUsage();
      previous = "";
    }
    accumulate(state, text.slice(previous.length), false);
    previous = text;
    return state.total;
  };
}

export const warningOf = (total: unknown) =>
  typeof total === "number" && total >= LIMIT
    ? `警告 初回レビュー以降の出力が暫定目安の ${LIMIT} トークンに達しました（取得分 ${total}）。`
    : null;

export interface UsageRecord {
  session_id: unknown;
  baseline?: number;
  tokens?: Usage;
  input_tokens?: unknown;
  cached_input_tokens?: unknown;
  duration_ms: number;
  output_tokens: unknown;
  cost_usd: unknown;
}

export const recordUsage = (
  root: string,
  phase: Phase,
  provider: Provider,
  data: UsageRecord,
) => {
  const { output_tokens, cost_usd, tokens, ...rest } = data;
  const step = stepUsage.getStore();
  if (step && tokens) step.usage = addUsage(step.usage ?? NO_USAGE, tokens);
  const cost = measured(cost_usd);
  if (step && !countsTokens(provider) && cost !== null)
    step.cost_usd = (step.cost_usd ?? 0) + cost;
  const row = {
    ...phase,
    provider,
    ...rest,
    input_tokens: measured(tokens?.input_tokens ?? data.input_tokens),
    cached_input_tokens: measured(
      tokens?.cached_input_tokens ?? data.cached_input_tokens,
    ),
    output_tokens: measured(output_tokens),
    cost_usd: cost,
  };
  try {
    appendFileSync(fileOf(root), JSON.stringify(row) + "\n");
  } catch (error) {
    warn(error);
  }
};

export type Charges = { usage?: Usage; cost_usd?: number };
export function totalsAfter(progress: Charges, step: Record<string, unknown>) {
  return progress.usage
    ? { total_usage: addUsage(progress.usage, step.usage) }
    : { total_cost_usd: (progress.cost_usd ?? 0) + countOf(step.cost_usd) };
}

export const baselineOf = (
  stored: Record<string, unknown>,
  thread: unknown,
): Usage =>
  typeof thread === "string"
    ? addUsage(NO_USAGE, objectOf(stored.thread_usage)?.[thread])
    : NO_USAGE;

const noteThreadUsage = (
  launchPath: string,
  current: Record<string, unknown> | null,
  reply: Record<string, unknown>,
): void => {
  if (current === null) return;
  const threads = objectOf(current.thread_usage) ?? {};
  const thread = String(reply.session_id);
  writeLaunch(launchPath, {
    ...current,
    thread_usage: {
      ...threads,
      [thread]: maxUsage(addUsage(NO_USAGE, threads[thread]), reply.usage),
    },
  });
};

export function recordTurnUsage(
  launchPath: string,
  phase: Phase,
  provider: Provider,
  turn: ChildTurn,
  run: ChildRun,
  durationMs: number,
) {
  const root = dirname(launchPath);
  if ("charge" in turn) return recordUsage(root, phase, provider, turn.charge);
  const { parsed, event } = turn;
  const session = typeof parsed === "string" ? run.resume : parsed.session_id;
  const stored = objectOf(readJson(launchPath));
  const baseline = baselineOf(stored ?? {}, run.fork ? run.resume : session);
  recordUsage(root, phase, provider, {
    session_id: session,
    baseline: baseline.output_tokens,
    tokens:
      typeof parsed === "string"
        ? undefined
        : usageSince(parsed.usage, baseline),
    duration_ms: durationMs,
    output_tokens: objectOf(event?.usage)?.output_tokens,
    cost_usd: event?.total_cost_usd,
  });
  if (typeof parsed !== "string") noteThreadUsage(launchPath, stored, parsed);
}

export const combinedCharges = (
  provider: Provider,
  ...entries: ({ usage?: unknown; cost_usd?: unknown } | null)[]
) =>
  countsTokens(provider)
    ? {
        usage: entries.reduce<Usage>(
          (sum, entry) => addUsage(sum, entry?.usage),
          NO_USAGE,
        ),
      }
    : {
        cost_usd: entries.reduce(
          (sum, entry) => sum + countOf(entry?.cost_usd),
          0,
        ),
      };

function lastCompleteLine(path: string) {
  const fd = openSync(path, "r");
  try {
    let position = fstatSync(fd).size;
    const parts: Buffer[] = [];
    while (position > 0) {
      const length = Math.min(position, 4096);
      position -= length;
      const chunk = Buffer.allocUnsafe(length);
      if (readSync(fd, chunk, 0, length, position) !== length) return null;
      const end = parts.length ? length : chunk.lastIndexOf(10);
      if (end < 0) continue;
      const start = chunk.subarray(0, end).lastIndexOf(10);
      parts.push(chunk.subarray(start + 1, end));
      if (start >= 0) break;
    }
    if (!parts.length) return null;
    return parts.length === 1
      ? parts[0].toString()
      : Buffer.concat(parts.reverse()).toString();
  } finally {
    closeSync(fd);
  }
}

const interruptedOf = (dir: string) => {
  if (existsSync(join(dir, "result.json"))) return null;
  try {
    const line = lastCompleteLine(join(dir, "progress.jsonl"));
    const progress = line && parseObject(line);
    if (!progress) return null;
    const { total_cost_usd, total_usage } = progress;
    if (typeof total_cost_usd === "number") return { total_cost_usd };
    const usage = objectOf(total_usage);
    return usage &&
      Object.keys(NO_USAGE).every((key) => typeof usage[key] === "number")
      ? { total_usage: usage }
      : null;
  } catch {
    return null;
  }
};

export const runsOf = (root: string, runId?: string) => {
  const ids = readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && /^run-\d+-\d+-[a-zA-Z0-9]+$/.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort();
  const runs = ids.flatMap((id) => {
    const result = objectOf(readJson(join(root, id, "result.json")));
    if (
      result?.action !== "run" ||
      !isProvider(result.provider) ||
      !listOf(result, "steps").length
    )
      return [];
    const { provider, usage, cost_usd } = result;
    return [
      countsTokens(provider) ? { provider, usage } : { provider, cost_usd },
    ];
  });
  const latest = ids.at(-1);
  return {
    latest_run: latest ? join(root, latest) : null,
    recorded_runs: runs.length ? runs : null,
    interrupted:
      runId && ids.includes(runId) ? interruptedOf(join(root, runId)) : null,
  };
};

export const spentOf = (provider: Provider, reply: Record<string, unknown>) =>
  countsTokens(provider)
    ? { usage: reply.usage }
    : { cost_usd: reply.total_cost_usd };

export const recordedUsageOf = (
  provider: Provider,
  reply: Record<string, unknown>,
) => (countsTokens(provider) ? { usage: reply.usage } : {});

export const sinceBaseline = <T extends Record<string, unknown>>(
  provider: Provider,
  reply: T,
  baseline: Usage,
): T =>
  countsTokens(provider)
    ? { ...reply, usage: usageSince(reply.usage, baseline) }
    : reply;

export const threadUsageOf = (record: unknown) => {
  const threads = objectOf(record)?.thread_usage;
  return threads === undefined ? {} : { thread_usage: threads };
};

export const runProgress = (provider: Provider) => ({
  steps: [] as Record<string, unknown>[],
  provider,
  ...(countsTokens(provider) ? { usage: NO_USAGE } : {}),
  cost_usd: 0,
});

const resumed = ["round", "changed", "duration_ms"];
const stepFields = {
  integrate: [],
  implement: ["duration_ms", "resumed"],
  reread: resumed,
  repair: resumed,
  continue: resumed,
  review: ["round", "verdict", "cost_usd", "usage"],
  capture: ["decision", "n"],
};
export function progressStep(
  provider: Provider,
  action: StepAction,
  result: Result,
  measured: Charges,
): Record<string, unknown> {
  const names = ["action", "ok", ...stepFields[action], "reason"];
  const step = Object.fromEntries(
    names
      .filter((name) => result[name] !== undefined)
      .map((name) => [name, result[name]]),
  );
  if (action !== "review") return { ...step, ...measured };
  if (Array.isArray(result.required))
    step.required_keys = result.required.map(
      (entry: unknown) => objectOf(entry)?.key,
    );
  const reviews = objectOf(result.reviews);
  if (!reviews) return step;
  const charges = combinedCharges(
    provider,
    ...SIDES.map((side) => objectOf(reviews[side])),
  );
  return { ...step, ...charges };
}

export function runLog(provider: Provider, dir: string) {
  const progress = runProgress(provider);
  const path = join(dir, "progress.jsonl");
  const root = dirname(dir);
  const reviewTotal = reviewTotalReader();
  function append(line: string): Problem | undefined {
    try {
      appendFileSync(path, line);
    } catch (error) {
      return { reason: "log-failed", detail: String(error) };
    }
  }
  async function measure(action: StepAction, execute: () => Promise<Result>) {
    const measured: Charges = {};
    const interrupted = (code: number) => {
      if (code !== 143 || (!measured.usage && measured.cost_usd === undefined))
        return;
      const total = totalsAfter(progress, measured);
      append(JSON.stringify({ action, interrupted: true, ...total }) + "\n");
    };
    process.once("exit", interrupted);
    const result = await stepUsage
      .run(measured, () =>
        new StageTiming(root).run(
          `step-${action}`,
          execute,
          (value) => value.ok,
        ),
      )
      .finally(() => process.off("exit", interrupted));
    return { action, result, measured };
  }
  function record(
    action: StepAction,
    result: Result,
    measured: Charges,
  ): Problem | undefined {
    const step = progressStep(provider, action, result, measured);
    progress.steps.push(step);
    const total = totalsAfter(progress, step);
    if (total.total_usage) progress.usage = total.total_usage;
    else progress.cost_usd = total.total_cost_usd;
    const warning = warningOf(reviewTotal(root));
    const line =
      JSON.stringify({ ...step, ...total, ...(warning && { warning }) }) + "\n";
    process.stderr.write(line);
    return append(line);
  }
  return { progress, measure, record };
}
