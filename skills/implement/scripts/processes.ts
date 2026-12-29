import { spawn, spawnSync } from "node:child_process";
import { holding } from "./launch/state.ts";

const KILL_DELAY_MS = 2_000;

interface CommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  output: string;
  stdout: string;
}

const runningGroups = new Map<number, () => Promise<void> | void>();

export const endGroup = (pid: number, name: NodeJS.Signals) => {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, name);
  } catch {}
};

export const sessionGroups = (
  listing: string,
  roots: Iterable<number>,
  launcherPid: number,
): Set<number> => {
  const groups = new Set(roots);
  const pending = new Set(groups);
  const rows = listing.split("\n").flatMap((line) => {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (!row) return [];
    const [, pid, parent, group] = row;
    return [{ pid: Number(pid), parent: Number(parent), group: Number(group) }];
  });
  const launcherGroup =
    rows.findLast(({ pid }) => pid === launcherPid)?.group ?? 0;
  const children = Map.groupBy(rows, (row) => row.parent);
  for (const parent of pending) {
    for (const { pid, group } of children.get(parent) ?? []) {
      groups.add(group);
      pending.add(pid);
    }
  }
  groups.delete(launcherGroup);
  return new Set(groups.values().filter((group) => group > 1));
};

export const endSessions = (pids: Iterable<number>, name: NodeJS.Signals) => {
  const roots = new Set(pids);
  if (name === "SIGKILL") for (const pid of roots) endGroup(pid, "SIGSTOP");
  try {
    const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid="], {
      encoding: "utf8",
      timeout: 2000,
      killSignal: "SIGKILL",
    });
    if (ps.status === 0) {
      for (const group of sessionGroups(ps.stdout, roots, process.pid))
        if (!roots.has(group)) endGroup(group, name);
    }
  } finally {
    for (const pid of roots) endGroup(pid, name);
  }
};

export const gatedCommand = (file: string, args: string[]) => [
  "-c",
  'IFS= read -r permit && [ "$permit" = go ] || exit 125; exec "$@"',
  "launch",
  file,
  ...args,
];

export function spawnGroup(
  file: string,
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
) {
  const child = spawn(
    holding ? "/bin/sh" : file,
    holding ? gatedCommand(file, args) : args,
    { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true },
  );
  child.stdin.on("error", () => {});
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  return child;
}

export const ISOLATION_READY = "\x06";

type Finish = (status: "passed" | "failed") => void;

export interface DevelopmentGate {
  signal?: AbortSignal;
  passed: Promise<boolean>;
  prepared: Finish;
  released: () => Finish;
}

export const runInGroup = (
  [file, ...args]: string[],
  cwd: string,
  timeoutMs: number,
  {
    env,
    tail,
    keepStdout,
    development,
    supervisor = false,
  }: {
    development?: DevelopmentGate;
    supervisor?: boolean;
    env?: NodeJS.ProcessEnv;
    tail?: number;
    keepStdout?: boolean;
  } = {},
): Promise<CommandResult | { error: string }> =>
  new Promise((done) => {
    const child = spawnGroup(file, args, cwd, env);
    const pid = child.pid;
    let output = "";
    let stdout = "";
    let timedOut = false;
    const collect = (chunk: string) => {
      output += chunk;
      if (tail) output = output.slice(-tail);
    };
    if (!development) child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    if (keepStdout)
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
    const startFailed = (error: string) => {
      development?.prepared("failed");
      done({ error });
    };
    child.on("error", (error) => {
      if (!pid) startFailed(error.message);
    });
    if (!pid) return;
    try {
      holding?.started(pid, true);
      if (!development) child.stdin.end(holding ? "go\n" : "");
      else if (holding) child.stdin.write("go\n");
    } catch (error) {
      endGroup(pid, "SIGKILL");
      return startFailed(String(error));
    }
    let phase: "preparing" | "waiting" | { finish: Finish } = "preparing";
    let interrupted = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (!runningGroups.delete(pid)) return;
      clearTimeout(timer);
      development?.signal?.removeEventListener("abort", terminate);
      child.stdout.destroy();
      child.stderr.destroy();
      holding?.ended();
      if (interrupted) return;
      const success = code === 0 && !timedOut;
      if (typeof phase === "object")
        phase.finish(success ? "passed" : "failed");
      else if (development) {
        if (phase === "preparing") development.prepared("failed");
        if (success) {
          code = null;
          output = "Missing isolated verification.";
        }
      }
      done({ code, signal, timedOut, output, stdout });
    };
    let stopping = false;
    const terminate = () => {
      if (stopping) return;
      stopping = true;
      if (development) child.stdin.end();
      clearTimeout(timer);
      if (supervisor) endGroup(pid, "SIGTERM");
      else endSessions([pid], "SIGKILL");
      timer = setTimeout(
        () => {
          if (supervisor) endSessions([pid], "SIGKILL");
          else endGroup(pid, "SIGKILL");
          timer = setTimeout(() => finish(null, null), KILL_DELAY_MS);
        },
        supervisor ? 5_000 : KILL_DELAY_MS,
      );
    };
    const timeout = () => {
      timedOut = true;
      terminate();
    };
    let timer = setTimeout(timeout, timeoutMs);
    if (development) {
      development.signal?.addEventListener("abort", terminate, { once: true });
      const started = performance.now();
      let allowed = false;
      void development.passed.then((passed) => {
        allowed = passed;
        if (!passed && runningGroups.has(pid)) terminate();
      });
      child.stdout.once("data", async (chunk: string) => {
        if (stopping) return;
        if (chunk !== ISOLATION_READY) return terminate();
        child.stdout.on("data", collect);
        phase = "waiting";
        development.prepared("passed");
        if (!allowed) {
          clearTimeout(timer);
          const remaining = timeoutMs - (performance.now() - started);
          if (
            !(await development.passed) ||
            stopping ||
            !runningGroups.has(pid)
          )
            return;
          timer = setTimeout(timeout, Math.max(0, remaining));
        }
        phase = { finish: development.released() };
        child.stdin.end("go\n");
      });
    }
    runningGroups.set(pid, () => {
      if (!supervisor) return endSessions([pid], "SIGKILL");
      if (child.exitCode !== null || child.signalCode !== null) return;
      interrupted = true;
      const stopped = new Promise<void>((resolve) =>
        child.once("exit", () => resolve()),
      );
      terminate();
      return stopped;
    });
    child.once("exit", (code, signal) => {
      if (!runningGroups.has(pid)) return;
      stopping = true;
      clearTimeout(timer);
      endGroup(pid, "SIGKILL");
      timer = setTimeout(() => finish(code, signal), KILL_DELAY_MS);
    });
    child.once("close", finish);
  });

export const logTailOf = (text: string): string =>
  text.replace(/\n+$/, "").split("\n").slice(-80).join("\n").slice(-6000);

export const endCommands = () =>
  Promise.all(
    Array.from(runningGroups.values(), (stop) => Promise.resolve(stop())),
  );
