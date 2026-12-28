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
import { parallelTiming } from "../scripts/verification/parallel-run.ts";
import {
  StageTiming,
  stageTimingOf,
  timeWorkflow,
} from "../scripts/stage-timing.ts";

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
        "integration",
        async () => {
          await first.run("mapping", async () => false, Boolean);
          return false;
        },
        Boolean,
      ),
      false,
    );
    const second = new StageTiming(dir);
    await second.run(
      "integration",
      () => second.run("mapping", async () => true, Boolean),
      Boolean,
    );
    assert.equal(stage(dir, "mapping").count, 2);
    assert.equal(stage(dir, "mapping").failed, 1);
    assert.equal(stage(dir, "mapping").passed, 1);
    assert.equal(stage(dir, "remeasure").status, "not-run");
    assert.equal(stage(dir, "remeasure").duration_ms, null);
    const { history } = stageTimingOf(dir).stage_timing;
    assert.deepEqual(
      history
        .filter((row) => row.stage === "integration")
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
    await timing.run("copy", async () => true, Boolean);
    appendFileSync(join(dir, "stage-timing.jsonl"), "broken\n");
    await timing.run("mapping", async () => true, Boolean);
    const result = stageTimingOf(dir).stage_timing;
    assert.equal(result.status, "partial");
    assert.deepEqual(
      result.history.map((row) => row.stage),
      ["copy", "mapping"],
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
      stage: "integration",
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
    assert.equal(stage(dir, "integration").passed, 1);
    assert.equal(stage(dir, "integration").duration_ms, 0);
    appendFileSync(file, JSON.stringify(end) + "\n");
    assert.equal(stageTimingOf(dir).stage_timing.status, "partial");
    assert.equal(stage(dir, "integration").duration_ms, null);
  }),
);

test(
  "leaving a scope fails only unfinished stages once",
  temporary((dir) => {
    const timing = new StageTiming(dir);
    const attempt = () => {
      using mapping = timing.start("mapping");
      using copy = timing.start("copy");
      copy("passed");
      return mapping;
    };
    const finish = attempt();
    finish("passed");
    assert.equal(stage(dir, "mapping").failed, 1);
    assert.equal(stage(dir, "copy").passed, 1);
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
    await timing.run("copy", async () => true, Boolean);
    appendFileSync(join(dir, "stage-timing.jsonl"), '{"event":');
    assert.equal(stageTimingOf(dir).stage_timing.status, "partial");
    assert.equal(stage(dir, "remeasure").status, "unknown");
    assert.equal(stage(dir, "copy").status, "partial");
    assert.equal(stage(dir, "copy").duration_ms, null);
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
      await unavailable.run(
        "integration",
        async () => "original result",
        Boolean,
      ),
      "original result",
    );
    const error = new Error("original failure");
    await assert.rejects(
      unavailable.run(
        "mapping",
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
    await shared.run("implementation", async () => true, Boolean);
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
        await new StageTiming(dir).run(
          "integration",
          async () => true,
          Boolean,
        ),
        true,
      );
      assert.equal(readFileSync(record, "utf8"), saved);
      assert.equal(stageTimingOf(dir).stage_timing.status, "unavailable");
    }),
  );
}

test("parallel completion waits count only the gap and keep missing measurements unknown", () => {
  const complete = (elapsed_ms: number) => ({ elapsed_ms });
  const rows = parallelTiming({
    parallel_runs: [
      { implementation: complete(10), verification: complete(30) },
      {
        implementation: { ...complete(25), reason: "reused" },
        verification: { ...complete(5), reused: true },
      },
      { implementation: complete(0), verification: complete(0) },
      { implementation: complete(4) },
    ],
  });
  assert.deepEqual(
    rows.map((r) => [
      r.elapsed_ms,
      r.combined_ms,
      r.implementation_wait_ms,
      r.verification_wait_ms,
    ]),
    [
      [30, 40, 20, 0],
      [25, 30, 0, 20],
      [0, 0, 0, 0],
      [null, null, null, null],
    ],
  );
  assert.equal(rows[1].implementation_reused, true);
  assert.equal(rows[1].verification_reused, true);
  assert.equal(rows[3].verification_reused, null);
});
