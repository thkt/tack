import { endGroup, endSessions, spawnGroup } from "./command-group.ts";
import { holding, errorMessage, parseObject, oneLine } from "./launch-state.ts";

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
  tools?: string;
  evidenceDir?: string;
  sessionId?: string;
  everyTurn?: boolean;
  onStart?: (pid: number) => void;
  onSession?: (id: string) => void;
}
export interface ChildOutcome {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
  sessionError?: string;
  launchFailed?: boolean;
}

const runningChildren = new Set<number>();

export const endAll = () => {
  if (runningChildren.size) endSessions(runningChildren, "SIGTERM");
};

type Event = Record<string, unknown>;
export const eventsOf = (text: string) =>
  text
    .split("\n")
    .map(parseObject)
    .filter((event) => event !== null);

interface SessionEvent {
  idOf: (event: Record<string, unknown>) => string | null;
  noun: string;
}

export const firstSession = (events: Event[], idOf: SessionEvent["idOf"]) =>
  events
    .values()
    .map(idOf)
    .find((id) => id !== null);

export const readOnly = (run: ChildRun) =>
  run.schema !== undefined && !run.writeReport;

export const runOnce = (
  command: string,
  argv: string[],
  run: ChildRun,
  session?: SessionEvent,
): Promise<ChildOutcome> =>
  new Promise((done) => {
    const { prompt, cwd, timeoutMs } = run;
    const startedAt = Date.now();
    const env = run.role
      ? {
          ...process.env,
          TACK_LAUNCH_ROLE: run.role,
          TACK_LAUNCH_SIDE: run.side,
        }
      : process.env;
    const gated = !!holding;
    const child = spawnGroup(command, argv, cwd, env);
    const pid = child.pid ?? 0;
    try {
      if (pid) {
        runningChildren.add(pid);
        holding?.started(pid);
        run.onStart?.(pid);
      }
    } catch (error) {
      runningChildren.delete(pid);
      child.stdin.destroy();
      endGroup(pid, "SIGKILL");
      done({
        code: -1,
        launchFailed: true,
        stdout: "",
        stderr: errorMessage(error),
        timedOut: false,
        durationMs: Date.now() - startedAt,
      });
      return;
    }
    let stdout = "";
    let pending = "";
    let onSession = run.onSession;
    let sessionError: string | undefined;
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (pid) endSessions([pid], "SIGKILL");
    }, timeoutMs);
    const finish = (outcome: Omit<ChildOutcome, "durationMs">) => {
      clearTimeout(timer);
      runningChildren.delete(pid);
      done({
        ...outcome,
        durationMs: Date.now() - startedAt,
        ...(sessionError && { sessionError }),
      });
    };
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (!session || !onSession) return;
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const event = parseObject(line);
        const id = event && session.idOf(event);
        if (id === null) continue;
        try {
          onSession(id);
        } catch (err) {
          sessionError = `launch.ts could not write the ${session.noun} ${id} to launch.json: ${errorMessage(err)}`;
          if (pid) endSessions([pid], "SIGKILL");
        }
        onSession = undefined;
        break;
      }
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on("error", (err) => {
      const { code, message }: NodeJS.ErrnoException = err;
      finish({
        code: -1,
        launchFailed: true,
        stdout,
        stderr: typeof code === "string" ? `${code}: ${message}` : message,
        timedOut: false,
      });
    });
    child.on("close", (code) => finish({ code, stdout, stderr, timedOut }));
    child.stdin.end(gated ? "go\n" + prompt : prompt);
  });

export type ChildTurn = {
  parsed: Record<string, unknown> | string;
  sessionLost: boolean;
  completedWithoutSession: boolean;
} & (
  | { event: Record<string, unknown> | null | undefined }
  | { charge: import("./usage.ts").UsageRecord }
);

export type Outcome = Pick<ChildOutcome, "code" | "timedOut" | "launchFailed"> &
  Pick<ChildTurn, "sessionLost" | "completedWithoutSession"> & {
    command: string;
    reply: Record<string, unknown> | string;
  };

const tailOf = (outcome: ChildOutcome): string =>
  oneLine(outcome.stderr.split("\n").slice(-3).join(" "));

const failureOf = (
  outcome: ChildOutcome,
  command: string,
  timeoutMs: number,
): string | null => {
  if (outcome.sessionError !== undefined)
    return `${outcome.sessionError}. launch.ts ended ${command}.`;
  if (outcome.timedOut)
    return `${command} was ended at its ${timeoutMs} ms limit. ${tailOf(outcome)}`;
  if (outcome.code !== 0)
    return `${command} exited ${outcome.code}. ${tailOf(outcome)}`;
  return null;
};

interface SessionReply extends Record<string, unknown> {
  session_id: string;
}

export const sessionReplyOf = (outcome: Outcome): SessionReply | string => {
  const { reply } = outcome;
  if (typeof reply === "string") return reply;
  if (typeof reply.session_id !== "string")
    return `the JSON ${outcome.command} printed has no session_id string.`;
  return reply as SessionReply;
};

export function childResult(
  outcome: ChildOutcome,
  turn: ChildTurn,
  command: string,
  timeoutMs: number,
): Outcome {
  const { parsed, sessionLost, completedWithoutSession } = turn;
  const reply =
    failureOf(outcome, command, timeoutMs) ??
    (typeof parsed === "string"
      ? `${parsed} ${tailOf(outcome)}`
      : "charge" in turn
        ? parsed
        : { ...parsed, duration_ms: outcome.durationMs });
  return {
    code: outcome.code,
    timedOut: outcome.timedOut,
    launchFailed: outcome.launchFailed,
    command,
    reply,
    sessionLost,
    completedWithoutSession,
  };
}
