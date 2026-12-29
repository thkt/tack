import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { endGroup } from "../scripts/processes.ts";
import { groupRunning, waitFor } from "./fixtures/process.ts";
import { useLaunchFixture } from "./fixtures/launcher.ts";

useLaunchFixture();

const blockedGroup = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name, "blocked");
    if (!name.startsWith("proof-test-") || !existsSync(file)) continue;
    const pid = Number(readFileSync(file, "utf8"));
    if (Number.isSafeInteger(pid) && pid > 1) return pid;
  }
};

for (const pattern of [
  "npm ci ignores scripts and bun test reports timeout",
  "test proof with never finishes",
]) {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    test(
      `${pattern} leaves no process group after runner ${signal}`,
      { timeout: 30_000 },
      async () => {
        const dir = mkdtempSync(join(tmpdir(), "proof-interruption-"));
        const runner = spawn(
          process.execPath,
          [
            "test",
            "--parallel=7",
            join(import.meta.dirname, "proof.test.ts"),
            "-t",
            pattern,
          ],
          {
            detached: true,
            stdio: "ignore",
            env: { ...process.env, TMPDIR: dir },
          },
        );
        const exited = once(runner, "exit");
        const stopped = () =>
          runner.exitCode !== null || runner.signalCode !== null;
        let group: number | undefined;
        try {
          assert.ok(
            await waitFor(() => !!blockedGroup(dir) || stopped(), 15_000),
          );
          group = blockedGroup(dir);
          assert.ok(
            group && groupRunning(group),
            "proof did not reach the blocking operation",
          );
          assert.ok(runner.pid);
          process.kill(-runner.pid, signal);
          assert.ok(await waitFor(stopped, 2_000), "runner did not exit");
          assert.deepEqual(await exited, [null, signal]);
          const pid = group;
          assert.ok(
            await waitFor(() => !groupRunning(pid), 4_000),
            `proof group ${pid} survived`,
          );
        } finally {
          if (runner.pid && !stopped()) endGroup(runner.pid, "SIGKILL");
          await exited;
          const pid = group ?? blockedGroup(dir);
          if (pid && groupRunning(pid)) {
            endGroup(pid, "SIGKILL");
            assert.ok(await waitFor(() => !groupRunning(pid), 5_000));
          }
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
  }
}
