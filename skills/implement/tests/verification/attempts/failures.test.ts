import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../../../scripts/launch/state.ts";
import { verify } from "../../../scripts/verification/independent.ts";
import {
  assertAllEnded,
  spawnLaunch,
  waitFor,
} from "../../fixtures/process.ts";
import {
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  run,
  sampleTest,
  useLaunchFixture,
  roundWorker,
} from "../../fixtures/launcher.ts";
import { draft } from "../fixtures/replies.ts";
import { setup } from "../fixtures/setup.ts";

useLaunchFixture();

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

test("a late draft cannot replace a newer attempt on the same agreement and base", async () => {
  const { start, worktree, f } = setup({ verify: [{ exit: 1 }] });
  assertStopped(start(), "verification-failed");
  const old = preparedAt(worktree)!;
  const before = launchRecord(worktree);
  await verify(old, ISSUE_REPLY.body, async (dir) => {
    rewriteLaunch(f, (stored) => ({
      ...stored,
      attempts: [{ id: "newer" }],
    }));
    writeFileSync(join(dir, "late.test.ts"), sampleTest("late"));
    return draft("late", "late");
  });
  assert.deepEqual(launchRecord(worktree), {
    ...before,
    attempts: [{ id: "newer" }],
  });
});

test("missing attempt records do not imply a termination cause", () => {
  const { start, worktree, f } = setup({
    implement: [{ change: true, exit: 7 }],
  });
  assertStopped(start(), "child-failed");
  rewriteLaunch(f, ({ attempts: _, ...stored }) => stored);
  const inspection = assertSucceeded(
    run(f, ["resume", worktree, "--inspect", "local"]),
  );
  assert.equal((inspection.summary as Record<string, unknown>).attempts, null);
});

for (const pending of [
  { session_id: "s-1", result: "" },
  { result: "finished" },
]) {
  test(`an incomplete saved reply cannot be delivered: ${JSON.stringify(pending)}`, () => {
    const { start, worktree, f, resume, roles } = setup({
      verify: [{ exit: 1 }],
    });
    assertStopped(start(), "verification-failed");
    rewriteLaunch(f, ({ attempts: _, ...stored }) => ({
      ...stored,
      pending_implementation: pending,
    }));
    const problem = assertStopped(resume(), "child-failed", "ask");
    assert.deepEqual((problem.next as { args: string[] }).args, [
      "resume",
      worktree,
      "--recover",
      "fresh",
    ]);
    assert.equal(launchRecord(worktree).integration, undefined);
    assert.deepEqual(roles(), ["verify"]);
  });
}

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
    const hook = `
if (role === "implement" && index === 1) {
  fs.writeFileSync(logs + "/changed", String(process.pid));
  waitForValue(() => fs.existsSync(logs + "/release"), 20000);
  process.exit(0);
}
`;
    roundWorker(f, { beforeReply: hook });
    await using waiting = spawnLaunch(f, { action: "run", worktree });
    const marker = join(f.logs, "changed");
    try {
      assert.ok(
        await waitFor(() => existsSync(marker), 10000),
        waiting.output.stderr,
      );
      await waiting.stop("SIGKILL");
      assertStopped(resume(), "child-left-running");
    } finally {
      writeFileSync(join(f.logs, "release"), "");
    }
    const pid = Number(readFileSync(marker, "utf8"));
    await assertAllEnded(() => [pid]);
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
    const history = launchRecord(worktree).attempts as {
      implementation?: unknown;
      confirmed_tree?: string;
    }[];
    assert.equal(history[1]!.implementation, undefined);
    assert.ok(history[2]!.confirmed_tree);
    assert.equal(roles().filter((role) => role === "verify").length, 1);
    assert.equal(roles().filter((role) => role === "implement").length, 3);
  },
);

test("save draft absence", () => {
  const { start, worktree } = setup({ verify: [{ exit: 7 }] });
  assertStopped(start(), "verification-failed");
  assert.partialDeepStrictEqual(launchRecord(worktree).verification, {
    stop: { absence: { reason: "exit", code: 7 } },
  });
});
test("repaired environment files require confirmation before resuming the worker", () => {
  const result = JSON.stringify({
    outside: "preflight:feature",
    cannot_reach: "none",
    better_approach: "none",
    capture_required: false,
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
