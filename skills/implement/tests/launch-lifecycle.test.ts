import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { once } from "node:events";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import {
  gatedCommand,
  runInGroup,
  endGroup,
} from "../scripts/command-group.ts";
import { hold } from "../scripts/holders.ts";
import { isRunning, useLaunchFixture, waitFor } from "./_launch-fixture.ts";

useLaunchFixture();

test("a launcher dying before registration never starts the requested command", () => {
  const root = createTempDir("launch-gate-");
  try {
    const args = gatedCommand("/bin/sh", ["-c", "touch started"]);
    const result = spawnSync("/bin/sh", args, { cwd: root, input: "" });
    assert.equal(result.status, 125);
    assert.ok(!existsSync(join(root, "started")));
  } finally {
    removeTempDir(root);
  }
});

test("PID reuse and an orphan empty reservation allow a fresh hold", () => {
  const root = createTempDir("launch-owner-");
  try {
    const dir = join(root, "launch-holders");
    mkdirSync(dir);
    for (const owner of [false, true]) {
      writeFileSync(join(dir, process.pid + ".children.json"), "[]");
      if (owner)
        writeFileSync(
          join(dir, process.pid + ".json"),
          JSON.stringify({
            pid: process.pid,
            action: "run",
            at: "2000-01-01T00:00:00Z",
          }),
        );
      const held = hold(root, "resume", root);
      assert.ok("release" in held);
      held.release();
    }
  } finally {
    removeTempDir(root);
  }
});

test("release preserves a live process group after its leader exits", async () => {
  const root = createTempDir("launch-group-");
  const child = spawn("/bin/sh", ["-c", "sleep 20 & echo $! > pid; wait"], {
    cwd: root,
    detached: true,
    stdio: "ignore",
  });
  const pid = child.pid!;
  try {
    const held = hold(root, "resume", root);
    assert.ok("release" in held);
    held.started(pid);
    assert.ok(await waitFor(() => existsSync(join(root, "pid")), 2000));
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    held.ended();
    held.release();
    const next = hold(root, "resume", root);
    assert.equal("reason" in next && next.reason, "child-left-running");
  } finally {
    endGroup(pid, "SIGKILL");
    removeTempDir(root);
  }
});

test(
  "timeout ends a detached descendant of a check",
  { timeout: 20000 },
  async () => {
    const root = createTempDir("launch-check-");
    const file = join(root, "pid");
    const script =
      'const c=require("node:child_process").spawn("/bin/sleep",["20"],{detached:true,stdio:"ignore"});require("node:fs").writeFileSync("pid",String(c.pid));setTimeout(()=>{},20000)';
    try {
      const result = await runInGroup(
        [process.execPath, "-e", script],
        root,
        5000,
      );
      assert.ok("timedOut" in result && result.timedOut);
      const pid = Number(readFileSync(file, "utf8"));
      assert.ok(await waitFor(() => !isRunning(pid), 5000));
    } finally {
      if (existsSync(file))
        endGroup(Number(readFileSync(file, "utf8")), "SIGKILL");
      removeTempDir(root);
    }
  },
);
