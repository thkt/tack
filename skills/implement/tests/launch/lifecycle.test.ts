import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { once } from "node:events";
import { createTempDir, removeTempDir } from "../../../_lib/sweep-temp-dirs.ts";
import { gatedCommand, runInGroup, endGroup } from "../../scripts/processes.ts";
import { hold } from "../../scripts/launch/lock.ts";
import { isRunning, waitFor } from "../fixtures/process.ts";
import { useLaunchFixture } from "../fixtures/launcher.ts";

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
      const next = hold(root, "resume", root);
      assert.ok("release" in next);
      const file = join(dir, process.pid + ".children.json");
      const before = readFileSync(file, "utf8");
      held.started(process.pid);
      assert.equal(readFileSync(file, "utf8"), before);
      held.ended();
      held.release();
      assert.equal(readFileSync(file, "utf8"), before);
      next.release();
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

test("exit zero before the isolation handshake cannot certify a check", async () => {
  const result = await runInGroup(
    ["/bin/sh", "-c", "exit 0"],
    process.cwd(),
    5000,
    {
      development: {
        passed: Promise.resolve(true),
        prepared: (status) => assert.equal(status, "failed"),
        released: () => assert.fail("unexpected release"),
      },
    },
  );
  assert.ok("code" in result);
  assert.equal(result.code, null);
  assert.match(result.output, /Missing isolated verification/);
});

test("development failure after readiness ends preparation once and never starts isolation", async () => {
  const decision = Promise.withResolvers<boolean>();
  const events: string[] = [];
  const result = await runInGroup(
    ["/bin/sh", "-c", "printf '\\006'; read permit"],
    process.cwd(),
    5000,
    {
      development: {
        passed: decision.promise,
        prepared: (status) => {
          events.push(status);
          decision.resolve(false);
        },
        released: () => assert.fail("unexpected release"),
      },
    },
  );
  assert.deepEqual(events, ["passed"]);
  assert.ok("code" in result && result.code !== 0 && !result.timedOut);
});
