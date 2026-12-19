/// <reference types="node" />
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { endGroup } from "./command-group.ts";
import { errorMessage, objectOf, parseObject } from "./launch-state.ts";

const CHILD_TOOLS = process.env.CLAUDE_RUN_TOOLS || "Read,Write,Edit,MultiEdit,Glob,Grep,LS";
const CHILD_DENIED = "Agent,Workflow";
export const GIVE_REPLY =
  "Your work in this session is done. Give its result now through the structured output, in the shape the schema asks for. Do no further work.";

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
export const sessionGroups = (listing: string, roots: Iterable<number>, launcherPid: number): Set<number> => {
  const groups = new Set(roots);
  const pending = new Set(groups);
  const rows = listing.split("\n").flatMap(line => {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (!row) return [];
    const [, pid, parent, group] = row.map(Number);
    return [{ pid, parent, group }];
  });
  const launcherGroup = rows.findLast(({ pid }) => pid === launcherPid)?.group ?? 0;
  const children = Map.groupBy(rows, row => row.parent);
  for (const parent of pending) {
    for (const { pid, group } of children.get(parent) ?? []) {
      groups.add(group);
      pending.add(pid);
    }
  }
  groups.delete(launcherGroup);
  return new Set(groups.values().filter((group) => group > 1));
};

const endSessions = (pids: Iterable<number>, name: NodeJS.Signals) => {
  const roots = new Set(pids);
  if (name === "SIGKILL") for (const pid of roots) endGroup(pid, "SIGSTOP");
  try {
    const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid="], { encoding: "utf8", timeout: 2000, killSignal: "SIGKILL" });
    if (ps.status === 0) {
      for (const group of sessionGroups(ps.stdout, roots, process.pid)) if (!roots.has(group)) endGroup(group, name);
    }
  } finally {
    for (const pid of roots) endGroup(pid, name);
  }
};

export const endAll = () => {
  if (runningChildren.size) endSessions(runningChildren, "SIGTERM");
};

const GITHUB_HOSTS = ["github.com", "api.github.com", "*.github.com"];

const givenSettingsOf = (cwd: string): Record<string, unknown> | string => {
  const given = process.env.CLAUDE_RUN_SETTINGS;
  if (!given) return {};
  if (/^\s*[{[]/.test(given)) {
    return parseObject(given) ?? `CLAUDE_RUN_SETTINGS is not a JSON object: ${given}`;
  }
  const path = resolve(cwd, given);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    return `CLAUDE_RUN_SETTINGS names a file that could not be read: ${errorMessage(err)}`;
  }
  return parseObject(text) ?? `CLAUDE_RUN_SETTINGS names ${path}, which does not hold a JSON object.`;
};

function deniedDomainsOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) return [...GITHUB_HOSTS];
  const denied = new Set<string>();
  for (const host of value) if (typeof host === "string") denied.add(host);
  for (const host of GITHUB_HOSTS) denied.add(host);
  return [...denied];
}

const sandboxedSettingsOf = (given: Record<string, unknown>): Record<string, unknown> => {
  const sandbox = objectOf(given.sandbox) ?? {};
  const network = objectOf(sandbox.network) ?? {};
  return {
    ...given,
    sandbox: {
      ...sandbox,
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      network: { ...network, strictAllowlist: true, deniedDomains: deniedDomainsOf(network.deniedDomains) },
    },
  };
};

export const claudeArgv = ({ model, effort, schema, resume, fork, tools, evidenceDir, sessionId, everyTurn }: ChildRun, given: Record<string, unknown>): string[] => {
  const format = everyTurn ? ["stream-json", "--verbose"] : ["json"];
  const argv = ["-p", "--model", model ?? "opus", "--output-format", ...format, "--allowedTools", tools ?? CHILD_TOOLS];
  argv.push("--disallowedTools", CHILD_DENIED);
  if (evidenceDir) argv.push("--add-dir", evidenceDir);
  if (effort) argv.push("--effort", effort);
  if (resume) argv.push("--resume", resume);
  if (resume && fork) argv.push("--fork-session");
  if (sessionId) argv.push("--session-id", sessionId);
  if (schema) argv.push("--json-schema", JSON.stringify(schema));
  argv.push("--settings", JSON.stringify(sandboxedSettingsOf(given)));
  return argv;
};

interface SessionEvent {
  idOf: (event: Record<string, unknown>) => string | null;
  noun: string;
}

export const runOnce = (command: string, argv: string[], run: ChildRun, session?: SessionEvent): Promise<ChildOutcome> =>
  new Promise((done) => {
    const { prompt, cwd, timeoutMs } = run;
    const startedAt = Date.now();
    const env = run.role ? { ...process.env, TACK_LAUNCH_ROLE: run.role, TACK_LAUNCH_SIDE: run.side } : process.env;
    const child = spawn(command, argv, { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const pid = child.pid ?? 0;
    if (pid) runningChildren.add(pid);
    if (pid) run.onStart?.(pid);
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
      done({ ...outcome, durationMs: Date.now() - startedAt, ...(sessionError && { sessionError }) });
    };
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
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
        return;
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      const message = typeof code === "string" ? `${code}: ${err.message}` : String(err.message);
      finish({ code: -1, launchFailed: true, stdout, stderr: message, timedOut: false });
    });
    child.on("close", (code) => finish({ code, stdout, stderr: stderr.slice(-4000), timedOut }));
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });

export const runClaudeOnce = (run: ChildRun): Promise<ChildOutcome> => {
  const given = givenSettingsOf(run.cwd);
  if (typeof given === "string") {
    return Promise.resolve({ code: 1, launchFailed: true, stdout: "", stderr: `claude was not started: ${given}`, timedOut: false, durationMs: 0 });
  }
  return runOnce("claude", claudeArgv(run, given), run);
};
