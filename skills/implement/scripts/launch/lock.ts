import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LAUNCH_FILE, readJson } from "../../../_lib/gate.ts";
import { errorMessage, placeJson } from "./state.ts";
import { isProvider } from "../child/provider.ts";
import { objectOf } from "../../../_lib/repository.ts";

const HOLDERS_DIR = "launch-holders";
const RECORD_NAME = /^[1-9][0-9]*\.json$/;

export interface HolderStop {
  reason: string;
  detail: string;
  holder?: Record<string, unknown>;
}

interface Holding {
  started: (pid: number, command?: boolean) => void;
  ended: () => void;
  release: () => void;
}

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const groupRunning = (pid: number): boolean => isRunning(-pid);

const removeFile = (path: string): void => {
  try {
    rmSync(path, { force: true });
  } catch {}
};

const STOP_ORDER = ["busy", "child-left-running", "holder-unreadable"] as const;
type Held = { file: string; pid: number; action: string; at: string };
interface RunningHolder extends Held, Record<string, unknown> {
  children: number[];
  command?: unknown;
}
type Judged =
  | { n: number; kind: "holder-unreadable"; holder: { file: string } }
  | { n: number; kind: "busy"; holder: Held }
  | { n: number; kind: "child-left-running"; holder: RunningHolder };

const reused = (pid: number, at: string) => {
  const now = Date.now();
  const ps = spawnSync("ps", ["-p", String(pid), "-o", "etime="], {
    env: { ...process.env, LC_ALL: "C" },
    encoding: "utf8",
    timeout: 2000,
  });
  const elapsed =
    ps.status === 0 &&
    /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(ps.stdout.trim());
  if (!elapsed) return false;
  const [, days = "0", hours = "0", minutes, seconds] = elapsed;
  const age =
    ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 +
    Number(seconds);
  return now - (age + 1) * 1000 > Date.parse(at);
};

const judge = (dir: string, name: string): Judged | null => {
  const n = Number(name.slice(0, -".json".length));
  const file = join(dir, name);
  const value = readJson(file, null);
  if (value === undefined) return null;
  const { pid, action, at, command, released } = objectOf(value) ?? {};
  if (pid !== n || typeof action !== "string" || typeof at !== "string")
    return { kind: "holder-unreadable", n, holder: { file } };
  const held = { file, pid, action, at };
  if (released !== true && isRunning(n) && !reused(n, at))
    return { kind: "busy", n, holder: held };
  const childrenFile = join(dir, `${n}.children.json`);
  const children = readJson(childrenFile, null);
  if (
    children !== undefined &&
    !(
      Array.isArray(children) &&
      children.every((pid) => Number.isInteger(pid) && pid > 0)
    )
  ) {
    return { kind: "holder-unreadable", n, holder: { file: childrenFile } };
  }
  const running = (children ?? []).filter(groupRunning);
  if (running.length > 0) {
    const holder = {
      ...held,
      children: running,
      ...(running.includes(command) ? { command } : {}),
    };
    return { kind: "child-left-running", n, holder };
  }
  removeFile(file);
  removeFile(childrenFile);
  return null;
};

const providerNameOf = (gateDir: string): string => {
  const recorded = objectOf(readJson(join(gateDir, LAUNCH_FILE)))?.provider;
  return isProvider(recorded) ? recorded : "claude";
};

const detailOf = (
  { kind, holder }: Judged,
  worktree: string,
  gateDir: string,
): string => {
  const { file } = holder;
  if (kind === "holder-unreadable")
    return `The record ${file} of a launch.ts working on ${worktree} cannot be read. Confirm with \`ps -axo pid,pgid,command\`, run outside any sandbox, that no launch.ts and no ${providerNameOf(gateDir)} it started is running on ${worktree}. Then delete ${file} and call again.`;
  const { pid, action, at } = holder;
  if (kind === "busy") {
    return `launch.ts ${action} (pid ${pid}, started ${at}) is working on ${worktree}. Wait for it to end, or end it, and call again. Its record is ${file}. Delete the record only when \`ps -p ${pid} -o command=\`, run outside any sandbox, shows a process that is not launch.ts.`;
  }
  const ids = holder.children.join(", ");
  if (holder.command !== undefined) {
    return `launch.ts ${action} (pid ${pid}) ended with a capture, check or proof group still running on ${worktree}. Confirm process group ids ${ids} before retrying. Its record is ${file}.`;
  }
  const name = providerNameOf(gateDir);
  return `launch.ts ${action} (pid ${pid}, started ${at}) ended and left ${name} running on ${worktree}. Process group ids still running: ${ids}. A ${name} that launch.ts ended on a signal is gone within a second, so call again first. If the groups stay, list their processes with \`ps -axo pid,pgid,command\`, run outside any sandbox, end each group that is ${name} with \`kill -TERM -- -<id>\`, and call again. Its record is ${file}. Delete the record only when ps shows that no process in those groups is ${name}.`;
};

function competingHolder(dir: string, own: string) {
  let first: Judged | null = null;
  for (const name of readdirSync(dir)) {
    if (!RECORD_NAME.test(name) || name === own) continue;
    const entry = judge(dir, name);
    if (entry === null) continue;
    if (
      first === null ||
      STOP_ORDER.indexOf(entry.kind) < STOP_ORDER.indexOf(first.kind) ||
      (entry.kind === first.kind && entry.n < first.n)
    )
      first = entry;
  }
  return first;
}

export const hold = (
  gateDir: string,
  action: string,
  worktree: string,
): Holding | HolderStop => {
  const dir = resolve(gateDir, HOLDERS_DIR);
  const own = `${process.pid}.json`;
  const recordFile = join(dir, own);
  const childrenFile = join(dir, `${process.pid}.children.json`);
  const owner = { pid: process.pid, action, at: new Date().toISOString() };
  const stop = (entry: Judged) => ({
    reason: entry.kind,
    detail: detailOf(entry, worktree, gateDir),
    holder: entry.holder,
  });
  let children: number[] | undefined;
  const release = () => {
    if (!children) return;
    const registered = children;
    children = undefined;
    if (registered.some(groupRunning)) {
      placeJson(recordFile, { ...owner, released: true });
      return;
    }
    removeFile(childrenFile);
    removeFile(recordFile);
  };
  try {
    mkdirSync(dir, { recursive: true });
    const existing = judge(dir, own);
    if (existing) return stop(existing);
    const reservation = readJson(childrenFile, null);
    if (Array.isArray(reservation) && !reservation.length)
      removeFile(childrenFile);
    writeFileSync(childrenFile, "[]\n", { flag: "wx" });
    children = [];
    placeJson(recordFile, owner);
  } catch (error) {
    release();
    return {
      reason: "holder-write-failed",
      detail: `launch.ts could not write its record under ${dir}: ${errorMessage(error)}`,
    };
  }
  const first = competingHolder(dir, own);
  if (first !== null) {
    release();
    return stop(first);
  }
  const ended = () => {
    if (!children) return;
    children = children.filter(groupRunning);
    try {
      placeJson(childrenFile, children);
    } catch {}
  };
  return {
    started: (pid, command) => {
      if (!children) return;
      children.push(pid);
      placeJson(childrenFile, children);
      if (command) placeJson(recordFile, { ...owner, command: pid });
    },
    ended,
    release,
  };
};

export let holding: Holding | null = null;

export const setHolding = (held: Holding | null): void => {
  holding = held;
};
