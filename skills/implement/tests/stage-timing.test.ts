import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  linkSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parallelTiming } from "../scripts/parallel.ts";
import { git } from "../../_lib/gate_record.ts";
import {
  StageTiming,
  stageTimingOf,
  timeWorkflow,
} from "../scripts/stage-timing.ts";

const temporary = (run: (dir: string) => void | Promise<void>) => async () => {
  const dir = mkdtempSync(join(tmpdir(), "tack-stage-timing-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const stage = (dir: string, name: string) =>
  stageTimingOf(dir).stage_timing.stages.find((row) => row.stage === name)!;

test(
  "overlapping workflows count only their own Git operations",
  temporary(async (dir) => {
    const gate = Promise.withResolvers<void>();
    const version = () => git(["--version"], dir);
    const first = timeWorkflow(dir, "--verify", async () => {
      version();
      await gate.promise;
      version();
      return { ok: true };
    });
    await timeWorkflow(dir, "--ready", async () => {
      version();
      return { ok: false };
    });
    gate.resolve();
    await first;
    const { history } = stageTimingOf(dir).stage_timing;
    assert.deepEqual(
      history.map((row) => [row.stage, row.status, row.counters?.git_count]),
      [
        ["workflow", "passed", 2],
        ["verify", "passed", undefined],
        ["workflow", "failed", 1],
        ["ready", "failed", undefined],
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
  "process death keeps an interrupted attempt distinct from running and zero duration success",
  temporary((dir) => {
    const live = new StageTiming(dir);
    live.start("mapping");
    assert.equal(stageTimingOf(dir).stage_timing.history[0].status, "running");
    assert.equal(stage(dir, "mapping").duration_ms, null);
    const module = new URL("../scripts/stage-timing.ts", import.meta.url)
      .pathname;
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `import { StageTiming } from ${JSON.stringify(module)}; new StageTiming(process.argv[1]).start("integration");`,
        dir,
      ],
      { encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
    assert.equal(
      stageTimingOf(dir).stage_timing.history[1].status,
      "interrupted",
    );
    assert.equal(stageTimingOf(dir).stage_timing.active_ms, null);
    assert.equal(stageTimingOf(dir).stage_timing.between_attempts_ms, null);
    live.close();
    assert.equal(stage(dir, "mapping").failed, 1);
  }),
);

test(
  "parallel intervals are unioned and the gap before resume is separate from execution",
  temporary((dir) => {
    const events = [
      {
        event: "start",
        invocation: "first",
        id: "a",
        attempt: "a",
        stage: "integration",
        at: 100,
        pid: process.pid,
      },
      {
        event: "start",
        invocation: "first",
        id: "b",
        attempt: "b",
        stage: "final-check",
        at: 150,
        pid: process.pid,
      },
      {
        event: "end",
        id: "b",
        at: 250,
        duration_ms: 100,
        outcome: "passed",
        complete: true,
      },
      {
        event: "end",
        id: "a",
        at: 200,
        duration_ms: 100,
        outcome: "failed",
        complete: true,
      },
      {
        event: "start",
        invocation: "next",
        id: "c",
        attempt: "c",
        stage: "integration",
        at: 500,
        pid: process.pid,
      },
      {
        event: "end",
        id: "c",
        at: 500,
        duration_ms: 0,
        outcome: "passed",
        complete: true,
      },
    ];
    writeFileSync(
      join(dir, "stage-timing.jsonl"),
      events.map((event) => JSON.stringify(event) + "\n").join(""),
    );
    const timing = stageTimingOf(dir).stage_timing;
    assert.equal(timing.active_ms, 150);
    assert.equal(timing.between_attempts_ms, 250);
    assert.equal(timing.between_invocations_ms, 250);
    assert.equal(timing.history[2].duration_ms, 0);
    assert.equal(timing.history[2].status, "passed");
    events[3].at = 99;
    writeFileSync(
      join(dir, "stage-timing.jsonl"),
      events.map((event) => JSON.stringify(event) + "\n").join(""),
    );
    assert.equal(stageTimingOf(dir).stage_timing.active_ms, null);
    assert.equal(stageTimingOf(dir).stage_timing.between_attempts_ms, null);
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
    assert.equal(stageTimingOf(dir).stage_timing.active_ms, null);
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
      ["running", "passed"],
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
