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
import { logRows } from "./launch/state.ts";

export function timeWorkflow<T extends { ok: boolean }>(
  dir: string,
  mode: string | undefined,
  advance: () => Promise<T>,
) {
  const timing = new StageTiming(dir);
  const phase =
    mode === "--publish" ? "publish" : mode === "--verify" ? "verify" : null;
  const passed = (value: T) => value.ok;
  return timing.run(
    "workflow",
    phase ? () => timing.run(phase, advance, passed) : advance,
    passed,
  );
}

const variants = [
  "base",
  "independent",
  "implementation",
  "joined",
  "remeasure",
] as const;
export type Variant = (typeof variants)[number];
const integrationStages = [
  "integration",
  "copy",
  "install",
  ...variants,
  "mapping",
  "final-check",
] as const;
const STAGES = [
  ...integrationStages,
  "development-check",
  "isolated-prepare",
  "isolated-check",
  "workflow",
  "publish",
  "verify",
  "step-implement",
  "step-integrate",
  "step-review",
  "step-capture",
  "step-repair",
  "step-reread",
  "step-continue",
] as const;
type Stage = (typeof STAGES)[number];
type Outcome = "passed" | "failed";
type Start = {
  event: "start";
  id: string;
  attempt: string;
  stage: Stage;
  variant?: Variant;
  at: number;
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

export class StageTiming {
  private complete = true;
  private readonly attempt = crypto.randomUUID();
  private sequence = 0;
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
    const id = `${this.attempt}-${++this.sequence}`;
    const started = performance.now();
    this.write({
      event: "start",
      id,
      attempt: this.attempt,
      stage,
      variant,
      at: Date.now(),
    });
    let finished = false;
    const finish = (outcome: Outcome) => {
      if (finished) return;
      finished = true;
      this.write({
        event: "end",
        id,
        at: Date.now(),
        duration_ms: performance.now() - started,
        outcome,
        complete: this.complete,
      });
    };
    return Object.assign(finish, { [Symbol.dispose]: () => finish("failed") });
  }

  async run<T>(
    stage: Stage,
    run: () => Promise<T>,
    passed: (value: T) => boolean,
    variant?: Variant,
  ): Promise<T> {
    using finish = this.start(stage, variant);
    const value = await run();
    finish(passed(value) ? "passed" : "failed");
    return value;
  }
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const eventOf = (value: Record<string, unknown> | null): Event | null => {
  if (!value) return null;
  if (typeof value.id !== "string" || !finite(value.at)) return null;
  if (
    value.variant !== undefined &&
    !variants.includes(value.variant as Variant)
  )
    return null;
  if (
    value.event === "start" &&
    typeof value.attempt === "string" &&
    STAGES.includes(value.stage as Stage)
  )
    return value as Start;
  if (
    value.event === "end" &&
    finite(value.duration_ms) &&
    (value.outcome === "passed" || value.outcome === "failed") &&
    typeof value.complete === "boolean"
  )
    return value as End;
  return null;
};

interface StageSummary {
  stage: Stage;
  count: number;
  status: "partial" | "recorded" | "unknown" | "not-run";
  passed: number;
  failed: number;
  unfinished: number;
  duration_ms: number | null;
}

function timingRows(directory: string) {
  try {
    return withLog(directory, constants.O_RDONLY, (fd) =>
      logRows(readFileSync(fd, "utf8")),
    );
  } catch {
    return [];
  }
}
export const stageTimingOf = (directory: string) => {
  const rows = timingRows(directory);
  const records = new Map<string, { start: Start; end?: End }>();
  let incomplete = false;
  for (const value of rows) {
    const event = eventOf(value);
    if (!event) {
      incomplete = true;
      continue;
    }
    const row = records.get(event.id);
    if (event.event === "start" && !row)
      records.set(event.id, { start: event });
    else if (event.event === "end" && row && !row.end) {
      row.end = event;
      if (!event.complete) incomplete = true;
    } else incomplete = true;
  }
  const history = Array.from(records.values(), ({ start, end }) => ({
    attempt: start.attempt,
    stage: start.stage,
    ...(start.variant ? { variant: start.variant } : {}),
    started_at: start.at,
    ended_at: end?.at ?? null,
    status: end?.outcome ?? ("unfinished" as const),
    duration_ms: end?.duration_ms ?? null,
  }));
  const recorded = incomplete ? "partial" : "recorded";
  const absent = incomplete ? "unknown" : "not-run";
  const byStage = Map.groupBy(history, (row) => row.stage);
  const stages = [
    ...new Set<Stage>([
      ...(rows.length ? integrationStages : []),
      ...byStage.keys(),
    ]),
  ].map((stage): StageSummary => {
    const rows = byStage.get(stage) ?? [];
    const counts = { passed: 0, failed: 0, unfinished: 0 };
    let duration = 0;
    for (const row of rows) {
      counts[row.status]++;
      duration += row.duration_ms ?? 0;
    }
    return {
      stage,
      count: rows.length,
      status: rows.length ? recorded : absent,
      ...counts,
      duration_ms:
        !incomplete && rows.length && !counts.unfinished ? duration : null,
    };
  });
  return {
    stage_timing: {
      status: rows.length ? recorded : "unavailable",
      history,
      stages,
    },
  };
};
