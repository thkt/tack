import { once } from "node:events";
import { endGroup, endSessions, spawnGroup } from "../processes.ts";
import { holding } from "../launch/lock.ts";
import { errorMessage, logRows } from "../launch/state.ts";
import { oneLine, nonEmpty } from "../../../_lib/repository.ts";

export interface ChildRun {
  prompt: string;
  role?: string;
  side?: "self" | "independent";
  writeReport?: boolean;
  model: string | undefined;
  effort: string | undefined;
  schema: Record<string, unknown> | undefined;
  cwd: string;
  timeoutMs: number;
  resume?: string;
  fork?: boolean;
  evidenceDirs?: string[];
  sessionId?: string;
  onSession?: (id: string) => void;
}

type Event = Record<string, unknown>;

interface Output {
  stdout: string;
  stderr: string;
  events?: Event[];
  sessionError?: string;
}

export interface ChildOutcome extends Output {
  code: number | null;
  timedOut: boolean;
  launchFailed?: boolean;
  durationMs: number;
}

const runningChildren = new Set<number>();

export const endAll = () => {
  if (runningChildren.size) endSessions(runningChildren, "SIGTERM");
};

const rowsOf = (text: string) =>
  logRows(text).filter((event) => event !== null);

export function eventsOf({ events, stdout }: Output) {
  if (!events?.length) return rowsOf(stdout);
  return stdout ? [...events, ...rowsOf(stdout)] : events;
}

interface SessionEvent {
  idOf: (event: Event) => string | null;
  noun: string;
}

export const firstSession = (
  events: Iterable<Event>,
  idOf: SessionEvent["idOf"],
) =>
  Iterator.from(events)
    .map(idOf)
    .find((id) => id !== null);

export const readOnly = (run: ChildRun) =>
  run.role === "mapping" ||
  run.role === "resolve" ||
  (run.schema !== undefined && !run.writeReport);

function takeRows(output: Output) {
  const end = output.stdout.lastIndexOf("\n");
  if (end < 0) return [];
  const rows = rowsOf(output.stdout.slice(0, end));
  output.stdout = output.stdout.slice(end + 1);
  const events = (output.events ??= []);
  // oxlint-disable-next-line no-restricted-syntax -- Append unbounded batches without spreading arguments or copying prior events.
  for (const row of rows) events.push(row);
  return rows;
}

function collectOutput(
  child: ReturnType<typeof spawnGroup>,
  output: Output,
  onSession: ChildRun["onSession"],
  session?: SessionEvent,
) {
  child.stderr.on("data", (chunk: string) => {
    output.stderr = (output.stderr + chunk).slice(-4000);
  });
  child.stdout.on("data", (chunk: string) => {
    output.stdout += chunk;
  });
  if (!session || !onSession) return;
  const readSession = () => {
    const id = firstSession(takeRows(output), session.idOf);
    if (id === undefined) return;
    child.stdout.off("data", readSession);
    try {
      onSession(id);
    } catch (error) {
      output.sessionError = `launch.ts could not write the ${session.noun} ${id} to launch.json: ${errorMessage(error)}`;
      if (child.pid) endSessions([child.pid], "SIGKILL");
    }
  };
  child.stdout.on("data", readSession);
}

function registerChild(child: ReturnType<typeof spawnGroup>) {
  const { pid } = child;
  if (!pid) return;
  try {
    holding?.started(pid);
  } catch (error) {
    child.stdin.destroy();
    endGroup(pid, "SIGKILL");
    return errorMessage(error);
  }
  runningChildren.add(pid);
}

function launchError({ code, message }: NodeJS.ErrnoException) {
  return typeof code === "string" ? `${code}: ${message}` : message;
}

export async function runOnce(
  command: string,
  argv: string[],
  run: ChildRun,
  session?: SessionEvent,
): Promise<ChildOutcome> {
  const startedAt = Date.now();
  const env = run.role
    ? { ...process.env, TACK_LAUNCH_ROLE: run.role, TACK_LAUNCH_SIDE: run.side }
    : process.env;
  const gated = !!holding;
  const child = spawnGroup(command, argv, run.cwd, env);
  const { pid } = child;
  const result = { stdout: "", stderr: "", timedOut: false };
  const failed = (stderr: string): ChildOutcome => ({
    ...result,
    code: -1,
    launchFailed: true,
    stderr,
    timedOut: false,
    durationMs: Date.now() - startedAt,
  });
  const error = registerChild(child);
  if (error !== undefined) return failed(error);

  collectOutput(child, result, run.onSession, session);
  using _timer = setTimeout(() => {
    result.timedOut = true;
    if (pid) endSessions([pid], "SIGKILL");
  }, run.timeoutMs);
  const closed = once(child, "close");
  child.stdin.end(gated ? "go\n" + run.prompt : run.prompt);
  const exit = await closed.catch(launchError);
  if (pid) runningChildren.delete(pid);
  if (typeof exit === "string") return failed(exit);
  return { ...result, code: exit[0], durationMs: Date.now() - startedAt };
}

export function lostSession(
  { code, timedOut, launchFailed, sessionError, stderr }: ChildOutcome,
  resume: string | undefined,
  message: string,
  rejection?: Record<string, unknown> | null,
) {
  if (
    !nonEmpty(resume) ||
    timedOut ||
    launchFailed ||
    sessionError !== undefined ||
    code === null ||
    (code === 0 && !rejection)
  )
    return false;
  if (typeof rejection?.error === "string" && rejection.error.includes(message))
    return true;
  return stderr.split("\n").some((line) => line.trimEnd().endsWith(message));
}

interface SessionStatus {
  sessionLost: boolean;
  completedWithoutSession: boolean;
}

export type ChildTurn = SessionStatus & {
  parsed: Record<string, unknown> | string;
} & (
    | { event: Event | null | undefined }
    | { charge: import("../usage.ts").UsageRecord }
  );

export function decodeTurn(
  {
    command,
    decode,
  }: {
    command: string;
    decode: (outcome: ChildOutcome, run: ChildRun) => ChildTurn;
  },
  outcome: ChildOutcome,
  run: ChildRun,
) {
  const turn = decode(outcome, run);
  if (
    run.resume &&
    !run.fork &&
    typeof turn.parsed !== "string" &&
    turn.parsed.session_id !== run.resume
  )
    turn.parsed = command + " returned a different session on resume.";
  return turn;
}

export interface Outcome extends SessionStatus {
  failure?:
    | { reason: "launch" | "timeout" | "interrupt" }
    | { reason: "exit"; code: number };
  command: string;
  reply: Record<string, unknown> | string;
}

const tailOf = (outcome: ChildOutcome): string =>
  oneLine(outcome.stderr.split("\n").slice(-3).join(" "));

function failureOf({
  launchFailed,
  timedOut,
  code,
}: ChildOutcome): Outcome["failure"] {
  if (launchFailed) return { reason: "launch" };
  if (timedOut) return { reason: "timeout" };
  if (code === null) return { reason: "interrupt" };
  if (code !== 0) return { reason: "exit", code };
}

interface SessionReply extends Record<string, unknown> {
  session_id: string;
}

export const sessionReplyOf = (outcome: Outcome): SessionReply | string => {
  const { reply } = outcome;
  if (typeof reply === "string") return reply;
  if (!nonEmpty(reply.session_id))
    return `the JSON ${outcome.command} printed has no session_id string.`;
  return reply as SessionReply;
};

export function childResult(
  outcome: ChildOutcome,
  turn: ChildTurn,
  command: string,
  timeoutMs: number,
): Outcome {
  const failure = failureOf(outcome);
  const result = (reply: Outcome["reply"]): Outcome => ({
    command,
    reply,
    failure,
    sessionLost: turn.sessionLost,
    completedWithoutSession: turn.completedWithoutSession,
  });
  if (outcome.sessionError !== undefined)
    return result(`${outcome.sessionError}. launch.ts ended ${command}.`);
  if (failure?.reason === "timeout")
    return result(
      `${command} was ended at its ${timeoutMs} ms limit. ${tailOf(outcome)}`,
    );
  if (failure)
    return result(`${command} exited ${outcome.code}. ${tailOf(outcome)}`);
  const { parsed } = turn;
  if (typeof parsed === "string") return result(`${parsed} ${tailOf(outcome)}`);
  if ("charge" in turn) return result(parsed);
  return result({ ...parsed, duration_ms: outcome.durationMs });
}
