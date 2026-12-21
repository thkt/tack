/// <reference types="node" />
import {
  appendFileSync,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";

import { join } from "node:path";

export const STAGES = [
  "integration",
  "copy",
  "install",
  "independent",
  "implementation",
  "joined",
  "remeasure",
  "mapping",
  "final-check",
] as const;
export type Stage = (typeof STAGES)[number];
const variants = [
  "independent",
  "implementation",
  "joined",
  "remeasure",
] as const satisfies readonly Stage[];
export type Variant = (typeof variants)[number];
type Outcome = "passed" | "failed";
type Start = {
  event: "start";
  id: string;
  attempt: string;
  invocation: string;
  stage: Stage;
  variant?: Variant;
  at: number;
  pid: number;
};
type End = {
  event: "end";
  id: string;
  at: number;
  duration_ms: number;
  outcome: Outcome;
  complete: boolean;
};
type Event = Start | End;
const fileOf = (directory: string) => join(directory, "stage-timing.jsonl");

function withLog<T>(
  directory: string,
  flags: number,
  use: (fd: number) => T,
): T {
  const fd = openSync(
    fileOf(directory),
    flags | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error("Invalid stage timing file");
    return use(fd);
  } finally {
    closeSync(fd);
  }
}

const invocation = `${process.pid}-${performance.timeOrigin}`;
let sequence = 0;

export class StageTiming {
  private complete = true;
  private pending = new Set<(outcome: Outcome) => void>();
  private readonly attempt = `${invocation}-${++sequence}`;
  constructor(private readonly directory: string) {}

  private write(event: Event) {
    try {
      withLog(
        this.directory,
        constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND,
        (fd) => appendFileSync(fd, JSON.stringify(event) + "\n"),
      );
    } catch {
      if (this.complete) {
        try {
          writeSync(2, "Stage timing unavailable; execution continues.\n");
        } catch {}
      }
      this.complete = false;
    }
  }

  start(stage: Stage, variant?: Variant) {
    const id = `${this.attempt}-${++sequence}`;
    const started = performance.now();
    this.write({
      event: "start",
      id,
      attempt: this.attempt,
      invocation,
      stage,
      variant,
      at: Date.now(),
      pid: process.pid,
    });
    const finish = (outcome: Outcome) => {
      if (!this.pending.delete(finish)) return;
      this.write({
        event: "end",
        id,
        at: Date.now(),
        duration_ms: performance.now() - started,
        outcome,
        complete: this.complete,
      });
    };
    this.pending.add(finish);
    return finish;
  }

  async run<T>(
    stage: Stage,
    run: () => Promise<T>,
    passed: (value: T) => boolean,
    variant?: Variant,
  ): Promise<T> {
    const finish = this.start(stage, variant);
    try {
      const value = await run();
      finish(passed(value) ? "passed" : "failed");
      return value;
    } catch (error) {
      finish("failed");
      throw error;
    }
  }

  close() {
    for (const finish of this.pending) finish("failed");
  }
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const eventOf = (line: string): Event | null => {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return null;
    const value = parsed as Record<string, unknown>;
    if (typeof value.id !== "string" || !finite(value.at)) return null;
    if (
      value.variant !== undefined &&
      !variants.includes(value.variant as Variant)
    )
      return null;
    if (
      value.event === "start" &&
      typeof value.attempt === "string" &&
      typeof value.invocation === "string" &&
      STAGES.includes(value.stage as Stage) &&
      finite(value.pid) &&
      Number.isSafeInteger(value.pid) &&
      value.pid > 0
    )
      return value as Start;
    if (
      value.event === "end" &&
      finite(value.duration_ms) &&
      (value.outcome === "passed" || value.outcome === "failed") &&
      typeof value.complete === "boolean"
    )
      return value as End;
  } catch {}
  return null;
};

const stateOf = (pid: number) => {
  try {
    process.kill(pid, 0);
    return "running" as const;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH"
      ? ("interrupted" as const)
      : ("unknown" as const);
  }
};

interface TimingHistory {
  attempt: string;
  invocation: string;
  stage: Stage;
  variant?: Variant;
  started_at: number;
  ended_at: number | null;
  status: "interrupted" | "running" | "unknown" | Outcome;
  duration_ms: number | null;
}

interface StageSummary {
  stage: Stage;
  count: number;
  status: "partial" | "recorded" | "unknown" | "not-run";
  passed: number;
  failed: number;
  unfinished: number;
  duration_ms: number | null;
}

interface TimingReport {
  status: "unavailable" | "partial" | "recorded";
  history: TimingHistory[];
  stages: StageSummary[];
  active_ms: number | null;
  between_attempts_ms: number | null;
  between_invocations_ms: number | null;
}

export const stageTimingOf = (
  directory: string,
): { stage_timing: TimingReport } => {
  let lines: string[];
  try {
    lines = withLog(directory, constants.O_RDONLY, (fd) =>
      readFileSync(fd, "utf8"),
    )
      .split("\n")
      .filter(Boolean);
    if (!lines.length)
      return {
        stage_timing: {
          status: "unavailable",
          history: [],
          stages: [],
          active_ms: null,
          between_attempts_ms: null,
          between_invocations_ms: null,
        },
      };
  } catch {
    return {
      stage_timing: {
        status: "unavailable",
        history: [],
        stages: [],
        active_ms: null,
        between_attempts_ms: null,
        between_invocations_ms: null,
      },
    };
  }
  const starts = new Map<string, Start>();
  const ends = new Map<string, End>();
  let incomplete = false;
  for (const line of lines) {
    const event = eventOf(line);
    if (!event) {
      incomplete = true;
      continue;
    }
    if (event.event === "start") {
      if (starts.has(event.id) || ends.has(event.id)) incomplete = true;
      starts.set(event.id, event);
    } else {
      if (ends.has(event.id) || !event.complete) incomplete = true;
      ends.set(event.id, event);
    }
  }
  const history = Array.from(starts.values(), (start) => {
    const end = ends.get(start.id);
    return {
      attempt: start.attempt,
      invocation: start.invocation,
      stage: start.stage,
      ...(start.variant ? { variant: start.variant } : {}),
      started_at: start.at,
      ended_at: end?.at ?? null,
      status: end?.outcome ?? stateOf(start.pid),
      duration_ms: end?.duration_ms ?? null,
    };
  });
  if (ends.keys().some((id) => !starts.has(id))) incomplete = true;
  const byStage = Map.groupBy(history, (row) => row.stage);
  const stages = STAGES.map((stage): StageSummary => {
    const rows = byStage.get(stage) ?? [];
    let passed = 0,
      failed = 0,
      unfinished = 0,
      duration = 0;
    for (const row of rows) {
      if (row.status === "passed") passed++;
      if (row.status === "failed") failed++;
      if (row.duration_ms === null) unfinished++;
      else duration += row.duration_ms;
    }
    return {
      stage,
      count: rows.length,
      status: rows.length
        ? incomplete
          ? "partial"
          : "recorded"
        : incomplete
          ? "unknown"
          : "not-run",
      passed,
      failed,
      unfinished,
      duration_ms: !incomplete && rows.length && !unfinished ? duration : null,
    };
  });
  const attempts = history.filter(
    (row) => row.stage === "integration" || row.stage === "final-check",
  );
  const intervals = attempts
    .filter((row) => row.ended_at !== null && row.ended_at >= row.started_at)
    .map((row) => ({
      start: row.started_at,
      end: row.ended_at!,
      invocation: row.invocation,
    }))
    .sort((a, b) => a.start - b.start);
  let active = 0,
    gaps = 0,
    betweenInvocations = 0;
  let previous: (typeof intervals)[number] | undefined;
  for (const interval of intervals) {
    if (previous && interval.start > previous.end) {
      const gap = interval.start - previous.end;
      gaps += gap;
      if (interval.invocation !== previous.invocation)
        betweenInvocations += gap;
    }
    active += Math.max(
      0,
      interval.end - Math.max(interval.start, previous?.end ?? 0),
    );
    if (!previous || interval.end > previous.end) previous = interval;
  }
  const known =
    !incomplete && attempts.length > 0 && intervals.length === attempts.length;
  return {
    stage_timing: {
      status: incomplete ? "partial" : "recorded",
      history,
      stages,
      active_ms: known ? active : null,
      between_attempts_ms: known ? gaps : null,
      between_invocations_ms: known ? betweenInvocations : null,
    },
  };
};
