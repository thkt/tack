import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import { verify } from "../scripts/verification.ts";
import {
  allEnded,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  run,
  sampleTest,
  spawnLaunch,
  waitFor,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import {
  comparison,
  draft,
  finding,
  rechecked,
} from "./_verification-replies.ts";
import { setup } from "./_verification.ts";

useLaunchFixture();

for (const first of ["implement", "verify"]) {
  for (const scenario of [
    "implementation",
    "verification",
    "both",
    "conflict",
  ]) {
    test(first + " finishes first with " + scenario, { timeout: 30000 }, () => {
      const conflict = scenario === "conflict";
      const work = scenario !== "verification";
      const proof = scenario === "verification" || scenario === "both";
      const question = finding("question", "save or reject seven");
      const files = { "result.test.ts": sampleTest("retry") };
      const { f, worktree, start, roles, resume } = setup({
        implement: [IMPLEMENTED, IMPLEMENTED],
        ...(conflict
          ? {
              verify: [
                { reply: draft("v", "no repair", [question]) },
                { reply: draft("v2", "no repair", [question]) },
              ],
              compare: [
                comparison("c", question),
                rechecked("c2", 2, question),
              ],
            }
          : {
              verify: [
                { files, reply: draft("v", "known") },
                { files, reply: draft("v2", "known") },
              ],
            }),
      });
      const file = join(f.bin, "claude");
      const hang = [work && "implement", proof && "verify"].filter(Boolean);
      const hook = `
if (process.env.TEST_CHILD_LIMITS && index === 0 && ["implement","verify"].includes(role)) {
  if (role !== "${first}") {
    const file = fs.readFileSync(${JSON.stringify(join(worktree, ".git"))}, "utf8").trim().slice(8) + "/agent-gate/launch.json";
    const end = Date.now() + 10000;
    while (Date.now() < end && !JSON.parse(fs.readFileSync(file, "utf8")).parallel_runs?.[0]?.${first === "implement" ? "implementation" : "verification"}) Bun.sleepSync(20);
  }
  if (${JSON.stringify(hang)}.includes(role)) {
    fs.writeFileSync(logs + "/timeout-" + role, "");
    Bun.sleepSync(20000);
  }
}
`;
      writeFileSync(
        file,
        readFileSync(file, "utf8").replace(
          "if (turn.reply !==",
          hook + "if (turn.reply !==",
        ),
      );
      const result = assertStopped(
        start({ TEST_CHILD_LIMITS: "1" }),
        conflict
          ? "verification-conflict"
          : proof
            ? "verification-failed"
            : "child-failed",
      );
      const runs = launchRecord(worktree).parallel_runs as Array<{
        implementation: {
          reason: string;
          elapsed_ms: number;
          worker_ms: number;
          recovery: string;
        };
        verification: {
          reason: string;
          elapsed_ms: number;
          worker_ms: number;
          recovery: string;
        };
      }>;
      assert.ok(runs?.length);
      const { implementation, verification } = runs[0]!;
      assert.deepEqual(result.parallel_runs, runs);
      assert.equal(implementation.reason, work ? "timeout" : "submitted");
      assert.equal(
        verification.reason,
        proof ? "timeout" : conflict ? "verification-conflict" : "accepted",
      );
      assert.equal(
        implementation.elapsed_ms < verification.elapsed_ms,
        first === "implement",
      );
      if (work) assert.ok(implementation.recovery);
      if (proof || conflict) assert.ok(verification.recovery);
      const inspection = assertSucceeded(
        run(f, ["resume", worktree, "--inspect", "local"]),
      );
      assert.match(String(inspection.local_report), /timeout/);
      if (conflict) assertStopped(resume(), "verification-conflict");
      else assertSucceeded(resume());
      assert.equal(
        roles().filter((role) => role === "implement").length,
        work ? 2 : 1,
      );
      assert.equal(
        roles().filter((role) => role === "verify").length,
        proof || conflict ? 2 : 1,
      );
      const history = launchRecord(worktree).parallel_runs as typeof runs;
      assert.deepEqual(history[0], runs[0]);
      assert.equal(history.length, 2);
      assert.equal(
        history[1]!.implementation.reason,
        work ? "submitted" : "reused",
      );
      assert.equal(
        history[1]!.verification.reason,
        conflict ? "verification-conflict" : "accepted",
      );
      assert.equal(history[1]!.implementation.worker_ms > 0, work);
      assert.equal(history[1]!.verification.worker_ms > 0, proof);
    });
  }
}

test("an empty answer leaves partial work unsubmitted and protects later edits", () => {
  const { start, worktree, resume, roles } = setup({
    implement: [{ change: true, reply: { session_id: "empty" } }, IMPLEMENTED],
  });
  assertStopped(start(), "child-failed");
  const record = launchRecord(worktree);
  assert.equal(record.pending_implementation, undefined);
  assert.equal(record.delivered_implementation, undefined);
  const work = record.implement as { dir: string; partial: string };
  assert.ok(work.partial);
  const path = join(work.dir, "CHANGE.md");
  writeFileSync(path, "external");
  assertStopped(resume(), "verification-failed");
  assert.equal(readFileSync(path, "utf8"), "external");
  assert.equal(roles().filter((role) => role === "implement").length, 1);
});

test("an unanswered comparison resumes after the draft and differs from a rejected answer", () => {
  const { start, worktree, resume, roles } = setup({
    compare: [
      { exit: 7 },
      { reply: { session_id: "invalid", result: "{}" } },
      comparison("ok"),
    ],
  });
  assertStopped(start(), "verification-failed");
  assertStopped(resume(), "verification-failed");
  const runs = launchRecord(worktree).parallel_runs as Array<{
    verification: { stage: string; reason: string; checkpoint: string };
  }>;
  assert.equal(runs[0]!.verification.stage, "comparison");
  assert.equal(runs[0]!.verification.checkpoint, "draft");
  assert.equal(runs[0]!.verification.reason, "exit");
  assert.equal(runs[1]!.verification.reason, "verification-failed");
  assertSucceeded(resume());
  assert.equal(roles().filter((role) => role === "verify").length, 1);
  assert.equal(roles().filter((role) => role === "implement").length, 1);
});

test("a late draft cannot replace a newer attempt on the same agreement and base", async () => {
  const { start, worktree, f } = setup({ verify: [{ exit: 1 }] });
  assertStopped(start(), "verification-failed");
  const old = preparedAt(worktree)!;
  const before = launchRecord(worktree);
  await verify(old, ISSUE_REPLY.body, async (dir) => {
    rewriteLaunch(f, (stored) => ({
      ...stored,
      parallel_runs: [{ id: "newer" }],
    }));
    writeFileSync(join(dir, "late.test.ts"), sampleTest("late"));
    return draft("late", "late");
  });
  assert.deepEqual(launchRecord(worktree), {
    ...before,
    parallel_runs: [{ id: "newer" }],
  });
});

test("legacy partial work has no inferred termination cause", () => {
  const { start, worktree, f } = setup({
    implement: [{ change: true, exit: 7 }],
  });
  assertStopped(start(), "child-failed");
  rewriteLaunch(f, ({ parallel_runs: _, ...stored }) => stored);
  const inspection = assertSucceeded(
    run(f, ["resume", worktree, "--inspect", "local"]),
  );
  assert.match(String(inspection.local_report), /並行担当の終了理由は未確認/);
  assert.equal(
    (inspection.summary as Record<string, unknown>).parallel_runs,
    null,
  );
});

for (const conflict of [false, true])
  test(
    "a write after implementation exit stays isolated across resume, conflict=" +
      conflict,
    () => {
      const question = finding("question", "save or reject seven");
      const { f, start, worktree, resume, roles } = setup({
        implement: [{ change: true, exit: 7 }, IMPLEMENTED],
        ...(conflict
          ? {
              verify: [
                { reply: draft("v", "no repair", [question]) },
                { reply: draft("v2", "no repair", [question]) },
              ],
              compare: [
                comparison("c", question),
                rechecked("c2", 2, question),
              ],
            }
          : {}),
      });
      const worker = join(f.bin, "claude");
      const hook = `
if (role === "verify") {
  const file = fs.readFileSync(${JSON.stringify(join(worktree, ".git"))}, "utf8").trim().slice(8) + "/agent-gate/launch.json";
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const done = JSON.parse(fs.readFileSync(file, "utf8")).parallel_runs?.[0]?.implementation;
    if (done) {
      fs.writeFileSync(done.dir + "/CHANGE.md", "late");
      break;
    }
    Bun.sleepSync(20);
  }
}
`;
      writeFileSync(
        worker,
        readFileSync(worker, "utf8").replace(
          "if (turn.reply !==",
          hook + "if (turn.reply !==",
        ),
      );
      assertStopped(
        start(),
        conflict ? "verification-conflict" : "verification-failed",
      );
      const dir = (launchRecord(worktree).implement as { dir: string }).dir;
      assert.equal(readFileSync(join(dir, "CHANGE.md"), "utf8"), "late");
      const external = assertStopped(resume(), "verification-failed");
      assert.equal((external.next as { args?: string[] }).args, undefined);
      assert.equal(roles().filter((role) => role === "implement").length, 1);
      assert.equal(readFileSync(join(dir, "CHANGE.md"), "utf8"), "late");
    },
  );

test("a legacy empty pending reply cannot be delivered", () => {
  const { start, worktree, f, resume, roles } = setup({
    verify: [{ exit: 1 }],
  });
  assertStopped(start(), "verification-failed");
  rewriteLaunch(f, ({ parallel_runs: _, ...stored }) => ({
    ...stored,
    pending_implementation: { session_id: "s-1", result: "" },
  }));
  const problem = assertStopped(resume(), "child-failed", "ask");
  assert.deepEqual((problem.next as { args: string[] }).args, [
    "resume",
    worktree,
    "--recover",
    "fresh",
  ]);
  assert.equal(launchRecord(worktree).integration, undefined);
  assert.deepEqual(roles().sort(), ["implement", "verify"]);
});

test(
  "SIGKILL during a resumed implementation requires confirmation of the exact interrupted tree",
  { timeout: 60000 },
  async () => {
    const { f, start, worktree, resume, roles, read } = setup({
      implement: [{ change: true, exit: 7 }, { change: true }, IMPLEMENTED],
    });
    assertStopped(start(), "child-failed");
    const { dir } = launchRecord(worktree).implement as { dir: string };
    const file = join(dir, "CHANGE.md");
    const worker = join(f.bin, "claude");
    const hook = `
if (role === "implement" && index === 1) {
  fs.writeFileSync(logs + "/changed", String(process.pid));
  const end = Date.now() + 20000;
  while (!fs.existsSync(logs + "/release") && Date.now() < end) Bun.sleepSync(20);
  process.exit(0);
}
`;
    writeFileSync(
      worker,
      readFileSync(worker, "utf8").replace(
        "if (turn.reply !==",
        hook + "if (turn.reply !==",
      ),
    );
    const waiting = spawnLaunch(f, { action: "run", worktree });
    const marker = join(f.logs, "changed");
    try {
      assert.ok(
        await waitFor(() => existsSync(marker), 10000),
        waiting.output.stderr,
      );
      waiting.child.kill("SIGKILL");
      await waiting.closed;
      assertStopped(resume(), "child-left-running");
    } finally {
      writeFileSync(join(f.logs, "release"), "");
    }
    const pid = Number(readFileSync(marker, "utf8"));
    assert.ok(await allEnded([pid]));
    const interrupted = readFileSync(file, "utf8");
    assert.equal(interrupted, "implement 0\nimplement 1\n");
    const stopped = assertStopped(resume(), "verification-failed", "ask");
    const args = (stopped.next as { args: string[] }).args;
    assert.deepEqual(args?.slice(0, 3), [
      "resume",
      worktree,
      "--resume-partial",
    ]);
    assert.equal(read("CHANGE.md"), "implement 0\n");
    writeFileSync(file, "external");
    assertStopped(run(f, args), "confirmation-mismatch");
    assert.equal(readFileSync(file, "utf8"), "external");
    assert.equal(roles().filter((role) => role === "implement").length, 2);
    writeFileSync(file, interrupted);
    assertSucceeded(run(f, args));
    assert.equal(read("CHANGE.md"), interrupted + "implement 2\n");
    const history = launchRecord(worktree).parallel_runs as {
      implementation?: unknown;
      confirmed_tree?: string;
    }[];
    assert.equal(history[1]!.implementation, undefined);
    assert.ok(history[2]!.confirmed_tree);
    assert.equal(roles().filter((role) => role === "verify").length, 1);
    assert.equal(roles().filter((role) => role === "implement").length, 3);
  },
);

for (const stage of ["draft", "comparison"])
  test("saved absence for " + stage, () => {
    const { start, worktree } = setup({
      [stage === "draft" ? "verify" : "compare"]: [{ exit: 7 }],
    });
    assertStopped(start(), "verification-failed");
    const record = launchRecord(worktree).verification as {
      stop: { detail: string };
    };
    assert.deepEqual(JSON.parse(record.stop.detail).absence, {
      reason: "exit",
      code: 7,
    });
  });

test("repaired environment files require confirmation before resuming the worker", () => {
  const result = JSON.stringify({
    outside: "preflight:feature",
    cannot_reach: "none",
    better_approach: "none",
  });
  const { f, start, worktree, resume, roles, read } = setup({
    implement: [{ reply: { session_id: "blocked", result } }, IMPLEMENTED],
  });
  assertStopped(start(), "check-environment");
  const { dir } = launchRecord(worktree).implement as { dir: string };
  writeFileSync(join(dir, "setup.txt"), "repair");
  const stopped = assertStopped(resume(), "verification-failed", "ask");
  assert.equal(roles().filter((role) => role === "implement").length, 1);
  assertSucceeded(run(f, (stopped.next as { args: string[] }).args));
  assert.equal(read("setup.txt"), "repair");
});
