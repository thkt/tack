/// <reference types="node" />
import { spawn } from "node:child_process";
import { holding } from "./launch-state.ts";

const KILL_DELAY_MS = 2_000;

export interface CommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  output: string;
  stdout: string;
}

const runningGroups = new Set<number>();

export const endGroup = (pid: number, name: NodeJS.Signals) => {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  try {
    process.kill(-pid, name);
  } catch {
  }
};

export const runInGroup = (
  [file, ...args]: string[], cwd: string, timeoutMs: number,
  { env, tail, keepStdout }: { env?: NodeJS.ProcessEnv; tail?: number; keepStdout?: boolean } = {},
): Promise<CommandResult | { error: string }> =>
  new Promise((done) => {
    const child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const pid = child.pid;
    let output = "";
    let stdout = "";
    let timedOut = false;
    const collect = (chunk: string) => {
      output += chunk;
      if (tail) output = output.slice(-tail);
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    if (keepStdout) child.stdout.on("data", chunk => { stdout += chunk; });
    child.on("error", error => {
      if (!pid) done({ error: error.message });
    });
    if (!pid) return;
    try {
      holding?.started(pid, true);
    } catch (error) {
      endGroup(pid, "SIGKILL");
      return done({ error: String(error) });
    }
    runningGroups.add(pid);
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (!runningGroups.delete(pid)) return;
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      holding?.ended();
      done({ code, signal, timedOut, output, stdout });
    };
    let timer = setTimeout(() => {
      timedOut = true;
      endGroup(pid, "SIGTERM");
      timer = setTimeout(() => {
        endGroup(pid, "SIGKILL");
        timer = setTimeout(() => finish(null, null), KILL_DELAY_MS);
      }, KILL_DELAY_MS);
    }, timeoutMs);
    child.once("exit", (code, signal) => {
      if (!runningGroups.has(pid)) return;
      clearTimeout(timer);
      endGroup(pid, "SIGKILL");
      timer = setTimeout(() => finish(code, signal), KILL_DELAY_MS);
    });
    child.once("close", finish);
  });

export const logTailOf = (text: string): string => text.replace(/\n+$/, "").split("\n").slice(-80).join("\n").slice(-6000);

export const endCommands = () => {
  for (const pid of runningGroups) endGroup(pid, "SIGKILL");
};
