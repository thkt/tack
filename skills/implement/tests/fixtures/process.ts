import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import type { WorktreeStep } from "./step.ts";
import { logLines } from "./command.ts";
import {
  SCRIPT,
  type Fixture,
  executable,
  launchEnv,
  stepArgs,
  assertStopped,
  worktreeOf,
  agree,
  gateDir,
} from "./launcher.ts";

export function fakeHangingClaude(f: Fixture): void {
  executable(
    f,
    "claude",
    `#!/bin/sh\nprintf '%s\\n' "$@" > "$LOGS/hanging-args"\npwd -P > "$LOGS/hanging-cwd"\necho $$ >> "$LOGS/hanging-claude-pids"\nsleep 60 &\necho $! >> "$LOGS/hanging-sleep-pids"\nwait\n`,
  );
}

export const pidsIn = (f: Fixture, name: string): number[] =>
  logLines(f, name).map(Number);

export const BACKGROUND_CHILD =
  'sleep 15 </dev/null >/dev/null 2>&1 & echo $! > "$LOGS/background"';

export async function assertChildEnded(f: Fixture) {
  const children = pidsIn(f, "background");
  try {
    assert.equal(children.length, 1);
    await assertAllEnded(() => children);
  } finally {
    killPids(children.filter(isRunning));
  }
}

function signalPid(pid: number, signal: 0 | "SIGKILL"): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    if (error.code === "ESRCH") return false;
    if (error.code !== "EPERM" || pid >= -1) throw error;
    const groups = execFileSync("/bin/ps", ["-A", "-o", "pgid=,stat="], {
      encoding: "utf8",
    });
    const live = groups
      .trim()
      .split("\n")
      .some((line) => {
        const [group, state] = line.trim().split(/\s+/);
        return Number(group) === -pid && !state.startsWith("Z");
      });
    if (!live || signal === 0) return live;
    throw error;
  }
}

export const isRunning = (pid: number) => signalPid(pid, 0);

export async function waitFor(
  condition: () => boolean,
  limitMs: number,
): Promise<boolean> {
  const until = Date.now() + limitMs;
  while (!condition()) {
    if (Date.now() > until) return false;
    await delay(50);
  }
  return true;
}

export function spawnLaunch(
  f: Fixture,
  args: WorktreeStep | string[],
  {
    env = {},
    cleanup,
  }: { env?: Record<string, string>; cleanup?: () => void } = {},
) {
  const cli = Array.isArray(args);
  const child = spawn(
    cli ? "bun" : process.execPath,
    cli ? [SCRIPT, ...args] : stepArgs(f, args),
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: launchEnv(f, env),
    },
  );
  const output = { stdout: "", stderr: "" };
  for (const stream of ["stdout", "stderr"] as const) {
    child[stream].setEncoding("utf8").on("data", (chunk: string) => {
      output[stream] += chunk;
    });
  }
  const closed: Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }> = once(child, "close").then(([code, signal]) => ({ code, signal }));
  const stop = (signal: NodeJS.Signals) => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill(signal);
    return closed;
  };
  return {
    pid: child.pid!,
    closed,
    output,
    stop,
    async [Symbol.asyncDispose]() {
      const done = stop("SIGKILL");
      try {
        cleanup?.();
      } finally {
        await done;
      }
    },
  };
}

type Waiting = ReturnType<typeof spawnLaunch>;

export function killPids(pids: number[]): void {
  for (const pid of pids) signalPid(pid, "SIGKILL");
}

async function signalWhileWaiting(
  f: Fixture,
  args: WorktreeStep,
  signal: NodeJS.Signals,
  pidFile: string,
  count: number,
  env: Record<string, string>,
  parentFile?: string,
) {
  const children = () => pidsIn(f, pidFile);
  const pids = () =>
    parentFile ? [...pidsIn(f, parentFile), ...children()] : children();
  await using waiting = spawnLaunch(f, args, {
    env,
    cleanup: () => killPids(pids()),
  });
  const started = await waitFor(() => children().length >= count, 20_000);
  assert.ok(
    started,
    `Timed out waiting for ${count} pids in ${pidFile}: ${waiting.output.stderr}`,
  );
  const recorded = new Set(pids());
  const ended = await waiting.stop(signal);
  await assertAllEnded(() => {
    for (const pid of pids()) recorded.add(pid);
    return [...recorded];
  });
  return {
    ...ended,
    ...waiting.output,
    pids: [...recorded],
  };
}

export function signalWhileClaudeWaits(
  f: Fixture,
  args: WorktreeStep,
  signal: NodeJS.Signals,
  claudes: number,
) {
  fakeHangingClaude(f);
  return signalWhileWaiting(
    f,
    args,
    signal,
    "hanging-sleep-pids",
    claudes,
    {},
    "hanging-claude-pids",
  );
}

export function signalWhileCommandWaits(
  f: Fixture,
  args: WorktreeStep,
  pidFile: string,
  count: number,
  env: Record<string, string> = {},
) {
  return signalWhileWaiting(f, args, "SIGTERM", pidFile, count, env);
}

export function assertEndedBySignal(
  result: Awaited<ReturnType<typeof signalWhileWaiting>>,
  claudes: number,
): void {
  assert.equal(
    result.code,
    143,
    `exit ${result.code} signal ${result.signal}: ${result.stderr}`,
  );
  assert.equal(result.stdout, "");
  assert.equal(result.pids.length, claudes * 2);
}

export const holdersOf = (f: Fixture): string =>
  join(gateDir(worktreeOf(f)), "launch-holders");

export const recordFilesOf = (f: Fixture): string[] =>
  existsSync(holdersOf(f))
    ? readdirSync(holdersOf(f))
        .filter((name) => /^\d+(\.children)?\.json$/.test(name))
        .sort()
    : [];

export const holderFile = (f: Fixture, pid: number, kind = ""): string =>
  join(holdersOf(f), `${pid}${kind}.json`);

export const readHolder = (f: Fixture, pid: number, kind = ""): unknown =>
  JSON.parse(readFileSync(holderFile(f, pid, kind), "utf8"));

export const groupRunning = (pid: number): boolean => isRunning(-pid);

export async function startWaiting(
  f: Fixture,
  args: WorktreeStep,
  claudes = 1,
): Promise<Waiting> {
  const waiting = spawnLaunch(f, args, {
    cleanup() {
      const groups = pidsIn(f, "hanging-claude-pids").map((pid) => -pid);
      killPids([...groups, ...pidsIn(f, "hanging-sleep-pids")]);
    },
  });
  try {
    const started = await waitFor(() => {
      if (pidsIn(f, "hanging-sleep-pids").length < claudes) return false;
      const children = readHolder(f, waiting.pid, ".children");
      const agents = pidsIn(f, "hanging-claude-pids");
      return (
        Array.isArray(children) &&
        agents.length >= claudes &&
        agents.every((pid) => children.includes(pid))
      );
    }, 20_000);
    assert.ok(
      started,
      `${claudes} claude started and recorded: ${waiting.output.stderr}`,
    );
    return waiting;
  } catch (error) {
    await waiting[Symbol.asyncDispose]();
    throw error;
  }
}

export async function implementWaiting(f: Fixture): Promise<Waiting> {
  fakeHangingClaude(f);
  return startWaiting(f, { action: "implement", worktree: worktreeOf(f) });
}

export const HELD_CALLS = [
  "inspect",
  "implement",
  "review",
  "repair",
  "agree",
  "reread",
  "continue",
  "run",
  "publishable",
  "published",
  "body",
  "capture",
] as const;

export function assertUnlocked(f: Fixture): void {
  const dir = holdersOf(f);
  assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []);
}

export async function assertAllEnded(readPids: () => number[]) {
  let alive: number[] = [];
  const ended = await waitFor(() => {
    const pids = readPids();
    assert.ok(pids.length > 0, "expected at least one recorded PID");
    alive = pids.filter(isRunning);
    return alive.length === 0;
  }, 5_000);
  assert.ok(ended, `still running after 5 seconds: ${alive.join(" ")}`);
}

export function testProviderHolders(
  provider: "agy" | "codex",
  arrange: () => Fixture,
) {
  for (const reason of ["child-left-running", "holder-unreadable"]) {
    test(`${reason} names the recorded ${provider} group`, () => {
      const f = arrange();
      const pid = spawnSync("true").pid as number;
      mkdirSync(holdersOf(f), { recursive: true });
      const owner = holderFile(f, pid);
      if (reason === "holder-unreadable") {
        writeFileSync(owner, "not json");
        const { detail } = assertStopped(agree(f), reason);
        assert.ok(
          String(detail).includes(`no launch.ts and no ${provider} it started`),
        );
        assert.doesNotMatch(String(detail), /no claude it started/);
        return;
      }
      const left = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      try {
        writeFileSync(
          owner,
          JSON.stringify({
            pid,
            action: "implement",
            at: new Date().toISOString(),
          }),
        );
        writeFileSync(
          holderFile(f, pid, ".children"),
          JSON.stringify([left.pid]),
        );
        const { detail, holder } = assertStopped(agree(f), reason);
        assert.deepEqual((holder as Record<string, unknown>).children, [
          left.pid,
        ]);
        for (const phrase of [
          `ended and left ${provider} running on `,
          `A ${provider} that launch.ts ended`,
          `end each group that is ${provider}`,
          `no process in those groups is ${provider}.`,
        ]) {
          assert.ok(String(detail).includes(phrase), phrase);
        }
      } finally {
        left.kill("SIGKILL");
      }
    });
  }
}
