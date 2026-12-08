import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { TestContext } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endAll, runClaudeOnce } from "../scripts/claude-child.ts";
import { runCodexOnce } from "../scripts/codex-child.ts";
import { runAgyOnce } from "../scripts/agy-child.ts";
import { waitFor } from "./_launch-fixture.ts";

export const skipIfPsUnavailable = (context: TestContext): boolean => {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid="]);
  if (!ps.error && ps.status !== 126 && ps.status !== 127) return false;
  context.skip("cannot run ps -A -o pid=,ppid=,pgid=");
  return true;
};

export const spawnGrandchild = (file: string) => `
const grandchild = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(file)}, String(grandchild.pid));
`;

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const recordedPid = (file: string): number => {
  const pid = Number(readFileSync(file, "utf8"));
  assert.ok(Number.isInteger(pid) && pid > 1, `invalid pid in ${file}`);
  return pid;
};

export const assertGrandchildEnded = async (file: string) => {
  const pid = recordedPid(file);
  assert.ok(await waitFor(() => !isAlive(pid), 5000), `grandchild ${pid} still exists`);
};

export const cleanGrandchild = (file: string) => {
  if (existsSync(file)) {
    const pid = recordedPid(file);
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
  }
};

export async function waitForChildExit<T>(result: Promise<T>, command: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${command} did not exit within 5 seconds`)), 5000);
    });
    return await Promise.race([result, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export const checkSessionStop = async (context: TestContext, command: "claude" | "codex" | "agy", stop: "timeout" | "endAll") => {
  if (skipIfPsUnavailable(context)) return;
  const dir = mkdtempSync(join(tmpdir(), "session-stop-"));
  const file = join(dir, "grandchild");
  let pid: number | undefined;
  const before = process.env.PATH;
  try {
    writeFileSync(join(dir, command), "#!/usr/bin/env bun\n" + spawnGrandchild(file) + "setTimeout(() => {}, 30000);", { mode: 0o755 });
    process.env.PATH = `${dir}:${before}`;
    const run = { claude: runClaudeOnce, codex: runCodexOnce, agy: runAgyOnce }[command];
    const result = run({
      prompt: "p", model: undefined, effort: undefined, schema: undefined, cwd: dir,
      timeoutMs: stop === "timeout" ? 1000 : 30000,
      onStart: (child) => { pid = child; },
    });
    if (stop === "endAll") {
      try {
        assert.ok(await waitFor(() => existsSync(file), 5000), "grandchild started");
      } finally {
        endAll();
      }
    }
    const outcome = await waitForChildExit(result, command);
    assert.equal(outcome.timedOut, stop === "timeout");
    assert.equal(outcome.code, null);
    await assertGrandchildEnded(file);
  } finally {
    process.env.PATH = before;
    if (pid && isAlive(pid)) process.kill(pid, "SIGKILL");
    cleanGrandchild(file);
    rmSync(dir, { recursive: true, force: true });
  }
};
