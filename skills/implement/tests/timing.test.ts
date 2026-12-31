import assert from "node:assert/strict";
import {
  appendFileSync,
  linkSync,
  symlinkSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { StageTiming, stageTimingOf, timeWorkflow } from "../scripts/timing.ts";

const temporary = (run: (dir: string) => void | Promise<void>) => async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), "tack-stage-timing-"));
  await run(directory.path);
};
const stage = (dir: string, name: string) =>
  stageTimingOf(dir).stage_timing.stages.find((row) => row.stage === name)!;

test(
  "overlapping workflows retain their own outcomes in start order",
  temporary(async (dir) => {
    const gate = Promise.withResolvers<void>();
    const first = timeWorkflow(dir, "--verify", async () => {
      await gate.promise;
      return { ok: true };
    });
    await timeWorkflow(dir, "--publish", async () => {
      return { ok: false };
    });
    gate.resolve();
    await first;
    const { history } = stageTimingOf(dir).stage_timing;
    assert.deepEqual(
      history.map((row) => [row.stage, row.status]),
      [
        ["workflow", "passed"],
        ["verify", "passed"],
        ["workflow", "failed"],
        ["publish", "failed"],
      ],
    );
  }),
);

test(
  "failed first attempt survives success on resume and absent stages have no duration",
  temporary(async (dir) => {
    const first = new StageTiming(dir);
    assert.equal(
      await first.run(
        "workflow",
        async () => {
          await first.run("acceptance", async () => false, Boolean);
          return false;
        },
        Boolean,
      ),
      false,
    );
    const second = new StageTiming(dir);
    await second.run(
      "workflow",
      () => second.run("acceptance", async () => true, Boolean),
      Boolean,
    );
    assert.equal(stage(dir, "acceptance").count, 2);
    assert.equal(stage(dir, "acceptance").failed, 1);
    assert.equal(stage(dir, "acceptance").passed, 1);
    assert.equal(stage(dir, "final-check").status, "not-run");
    assert.equal(stage(dir, "final-check").duration_ms, null);
    const { history } = stageTimingOf(dir).stage_timing;
    assert.deepEqual(
      history
        .filter((row) => row.stage === "workflow")
        .map((row) => row.status),
      ["failed", "passed"],
    );
    assert.notEqual(history[0].attempt, history[2].attempt);
  }),
);

test(
  "timing keeps valid records after a malformed row and marks the history partial",
  temporary(async (dir) => {
    const timing = new StageTiming(dir);
    await timing.run("install", async () => true, Boolean);
    appendFileSync(join(dir, "stage-timing.jsonl"), "broken\n");
    await timing.run("acceptance", async () => true, Boolean);
    const result = stageTimingOf(dir).stage_timing;
    assert.equal(result.status, "partial");
    assert.deepEqual(
      result.history.map((row) => row.stage),
      ["install", "acceptance"],
    );
  }),
);

test(
  "old start records without an end stay unfinished even with a live PID",
  temporary((dir) => {
    const start = {
      event: "start",
      invocation: "old",
      id: "a",
      attempt: "first",
      stage: "workflow",
      at: 100,
      pid: process.pid,
    };
    const end = {
      event: "end",
      id: "a",
      at: 101,
      duration_ms: 0,
      outcome: "passed",
      complete: true,
    };
    const file = join(dir, "stage-timing.jsonl");
    appendFileSync(file, JSON.stringify(start) + "\n");
    const timing = stageTimingOf(dir).stage_timing;
    assert.equal(timing.history[0].status, "unfinished");
    assert.equal(timing.stages[0].duration_ms, null);
    appendFileSync(file, JSON.stringify(end) + "\n");
    assert.equal(stage(dir, "workflow").passed, 1);
    assert.equal(stage(dir, "workflow").duration_ms, 0);
    appendFileSync(file, JSON.stringify(end) + "\n");
    assert.equal(stageTimingOf(dir).stage_timing.status, "partial");
    assert.equal(stage(dir, "workflow").duration_ms, null);
  }),
);

test(
  "leaving a scope fails only unfinished stages once",
  temporary((dir) => {
    const timing = new StageTiming(dir);
    const attempt = () => {
      using acceptance = timing.start("acceptance");
      using install = timing.start("install");
      install("passed");
      return acceptance;
    };
    const finish = attempt();
    finish("passed");
    assert.equal(stage(dir, "acceptance").failed, 1);
    assert.equal(stage(dir, "install").passed, 1);
    assert.equal(stageTimingOf(dir).stage_timing.status, "recorded");
  }),
);

test(
  "old records, unreadable telemetry and a truncated append cannot invent success",
  temporary(async (dir) => {
    writeFileSync(
      join(dir, "launch.json"),
      JSON.stringify({ checks: [{ outcome: "passed", exit_code: 0 }] }),
    );
    assert.equal(stageTimingOf(dir).stage_timing.status, "unavailable");
    writeFileSync(join(dir, "stage-timing.jsonl"), "");
    assert.equal(stageTimingOf(dir).stage_timing.status, "unavailable");
    const timing = new StageTiming(dir);
    await timing.run("install", async () => true, Boolean);
    appendFileSync(join(dir, "stage-timing.jsonl"), '{"event":');
    assert.equal(stageTimingOf(dir).stage_timing.status, "partial");
    assert.equal(stage(dir, "final-check").status, "unknown");
    assert.equal(stage(dir, "install").status, "partial");
    assert.equal(stage(dir, "install").duration_ms, null);
    rmSync(join(dir, "stage-timing.jsonl"));
    mkdirSync(join(dir, "stage-timing.jsonl"));
    assert.equal(stageTimingOf(dir).stage_timing.status, "unavailable");
  }),
);

test(
  "telemetry write failures preserve results, exceptions and overlapping asynchronous state",
  temporary(async (dir) => {
    mkdirSync(join(dir, "stage-timing.jsonl"));
    const unavailable = new StageTiming(dir);
    assert.equal(
      await unavailable.run("workflow", async () => "original result", Boolean),
      "original result",
    );
    const error = new Error("original failure");
    await assert.rejects(
      unavailable.run(
        "acceptance",
        async () => {
          throw error;
        },
        Boolean,
      ),
      (value) => value === error,
    );
    rmSync(join(dir, "stage-timing.jsonl"), { recursive: true });
    const shared = new StageTiming(dir);
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = shared.run(
      "independent",
      async () => {
        await waiting;
        return false;
      },
      Boolean,
    );
    await shared.run("isolated-check", async () => true, Boolean);
    assert.deepEqual(
      stageTimingOf(dir).stage_timing.history.map((row) => row.status),
      ["unfinished", "passed"],
    );
    release();
    await first;
    assert.deepEqual(
      stageTimingOf(dir).stage_timing.history.map((row) => row.status),
      ["failed", "passed"],
    );
    assert.doesNotMatch(
      readFileSync(join(dir, "stage-timing.jsonl"), "utf8"),
      /original|\/private\/|PATH|output/,
    );
  }),
);

for (const link of [symlinkSync, linkSync]) {
  test(
    `timing never appends to a linked launch record via ${link.name}`,
    temporary(async (dir) => {
      const record = join(dir, "launch.json");
      const saved = JSON.stringify({ outcome: "passed" });
      writeFileSync(record, saved);
      link(record, join(dir, "stage-timing.jsonl"));
      assert.equal(
        await new StageTiming(dir).run("workflow", async () => true, Boolean),
        true,
      );
      assert.equal(readFileSync(record, "utf8"), saved);
      assert.equal(stageTimingOf(dir).stage_timing.status, "unavailable");
    }),
  );
}
