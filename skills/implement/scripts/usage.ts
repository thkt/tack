/// <reference types="node" />
import { AsyncLocalStorage } from "node:async_hooks";
import { addUsage, countOf, NO_USAGE, type Usage } from "./codex-child.ts";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Provider, type Side, parseObject } from "./launch-state.ts";

export const stepUsage = new AsyncLocalStorage<Charges>();

const LIMIT = 150_000;
const fileOf = (root: string) => join(root, "usage.jsonl");

export interface Phase {
  action:
    | "body"
    | "verification"
    | "implement"
    | "review"
    | "repair"
    | "continue"
    | "reread";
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
  for (const line of text.split("\n")) {
    if (!line) continue;
    const row = parseObject(line);
    if (!row) continue;
    const { provider, action, round, side, session_id, duration_ms, cost_usd } =
      row;
    if (action === "review") state.reviewing = true;
    let output_tokens = measured(row.output_tokens);
    if (
      typeof provider === "string" &&
      provider !== "claude" &&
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

export const usageOf = (root: string) =>
  accumulate(initialUsage(), historyOf(fileOf(root)), true);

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

export const warningOf = (total: number | null) =>
  total !== null && total >= LIMIT
    ? `警告 初回レビュー以降の出力が暫定目安の ${LIMIT} トークンに達しました（取得分 ${total}）。`
    : null;

export const recordUsage = (
  root: string,
  phase: Phase,
  provider: Provider,
  data: {
    session_id: unknown;
    baseline?: number;
    tokens?: Usage;
    input_tokens?: unknown;
    cached_input_tokens?: unknown;
    duration_ms: number;
    output_tokens: unknown;
    cost_usd: unknown;
  },
) => {
  const { output_tokens, cost_usd, tokens, ...rest } = data;
  const step = stepUsage.getStore();
  if (step && tokens) step.usage = addUsage(step.usage ?? NO_USAGE, tokens);
  if (step && provider === "claude" && measured(cost_usd) !== null)
    step.cost_usd = (step.cost_usd ?? 0) + Number(cost_usd);
  const row = {
    ...phase,
    provider,
    ...rest,
    input_tokens: measured(tokens?.input_tokens ?? data.input_tokens),
    cached_input_tokens: measured(
      tokens?.cached_input_tokens ?? data.cached_input_tokens,
    ),
    output_tokens: measured(output_tokens),
    cost_usd: measured(cost_usd),
  };
  try {
    appendFileSync(fileOf(root), JSON.stringify(row) + "\n");
  } catch (error) {
    warn(error);
  }
};

export type Charges = { usage?: Usage; cost_usd?: number };
export function chargesFor(
  action: string,
  parallel: boolean,
  reported: Record<string, unknown>,
  measured: Charges,
) {
  if (action === "review") return reported;
  if (action === "implement" && parallel) {
    const { usage: _, cost_usd: __, ...fields } = reported;
    return { ...fields, ...measured };
  }
  return { ...reported, ...measured };
}

export function totalsAfter(progress: Charges, step: Record<string, unknown>) {
  return progress.usage
    ? { total_usage: addUsage(progress.usage, step.usage) }
    : { total_cost_usd: (progress.cost_usd ?? 0) + countOf(step.cost_usd) };
}
