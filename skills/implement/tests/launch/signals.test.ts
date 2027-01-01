import {
  confirmInterrupted,
  CLEAN_RUN,
  fakeClaude,
  SESSION_REPLY,
  SESSION_CHANGE,
  run,
  outputOf,
  assertStopped,
  assertSucceeded,
  worktreeOf,
  launchPathOf,
  flagValue,
  fakeRounds,
  roundCalls,
  prepared,
  agree,
  useLaunchFixture,
  ranOk,
  actionsOf,
} from "../fixtures/launcher.ts";
import {
  WAIT_FOR_SIGNAL,
  fakeHangingClaude,
  pidsIn,
  signalWhileClaudeWaits,
  assertEndedBySignal,
  recordFilesOf,
  readHolder,
  startWaiting,
} from "../fixtures/process.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";

useLaunchFixture();

test("a run reaching its time limit leaves progress but no completed result", () => {
  const f = prepared();
  fakeClaude(f, "sleep 4\n" + SESSION_CHANGE + SESSION_REPLY);
  const result = run(
    f,
    { action: "run", worktree: worktreeOf(f) },
    { LAUNCH_RUN_TIMEOUT_MS: "1000" },
  );
  assert.equal(result.status, 143);
  assert.equal(result.stdout, "");
  const latest = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  ).latest_run as string;
  assert.ok(existsSync(join(latest, "progress.jsonl")));
  assert.ok(!existsSync(join(latest, "result.json")));
  const { run_id, next } = JSON.parse(result.stderr.trim());
  assert.deepEqual(next.args, ["resume", worktreeOf(f), "--run-id", run_id]);
  assert.equal(join(dirname(launchPathOf(f)), run_id), latest);
  const snapshot = outputOf(run(f, next.args));
  assert.equal((snapshot.summary as Record<string, unknown>).interrupted, null);
});

test("run stopped by SIGTERM while implement waits resumes the same session on the next run", async () => {
  const f = prepared();
  const result = await signalWhileClaudeWaits(
    f,
    { action: "run", worktree: worktreeOf(f) },
    "SIGTERM",
  );
  assertEndedBySignal(result);
  assert.equal(pidsIn(f, "hanging-claude-pids").length, 1);
  const first = readFileSync(join(f.logs, "hanging-args"), "utf8").split("\n");
  fakeRounds(f, CLEAN_RUN);
  assert.equal(assertSucceeded(confirmInterrupted(f)).resumed, true);
  assert.deepEqual(actionsOf(ranOk(f)), ["review"]);
  assert.equal(
    flagValue(roundCalls(f)[0].args, "--resume"),
    flagValue(first, "--session-id"),
  );
});

test("while run waits for the implement claude, its record has action run and holds that claude's pid, and agree stops with busy naming run", async () => {
  const f = prepared();
  fakeHangingClaude(f);
  await using waiting = await startWaiting(f, {
    action: "run",
    worktree: worktreeOf(f),
  });
  assert.equal(
    (readHolder(f, waiting.pid) as Record<string, unknown>).action,
    "run",
  );
  assert.deepEqual(
    readHolder(f, waiting.pid, ".children"),
    pidsIn(f, "hanging-claude-pids"),
  );
  assert.deepEqual(
    recordFilesOf(f),
    [`${waiting.pid}.children.json`, `${waiting.pid}.json`].sort(),
  );
  const worktree = worktreeOf(f);
  const live = assertSucceeded(
    run(f, ["resume", worktree, "--inspect", "local"]),
  );
  const latest = (live.summary as { latest_run: string }).latest_run;
  const snapshot = assertSucceeded(
    run(f, ["resume", worktree, "--run-id", basename(latest)]),
  );
  assert.equal(
    (snapshot.summary as Record<string, unknown>).latest_run,
    latest,
  );
  const out = assertStopped(agree(f), "busy");
  assert.equal((out.holder as Record<string, unknown>).action, "run");
});

test("while run waits for independent review after implement, its children record holds the reviewer pid and not the implement claude's", async () => {
  const f = prepared();
  fakeClaude(
    f,
    `
if [ "$TACK_LAUNCH_ROLE" = implement ]; then
  echo $$ > "$LOGS/implement-pid"
  ${SESSION_CHANGE}${SESSION_REPLY}
  exit 0
fi
[ "$TACK_LAUNCH_ROLE" = independent ] || exit 1
${WAIT_FOR_SIGNAL}`,
  );
  await using waiting = await startWaiting(f, {
    action: "run",
    worktree: worktreeOf(f),
  });
  const children = readHolder(f, waiting.pid, ".children") as number[];
  assert.deepEqual(children, pidsIn(f, "hanging-claude-pids"));
  assert.equal(children.length, 1);
  const [implementer] = pidsIn(f, "implement-pid");
  assert.ok(implementer > 0);
  assert.ok(!children.includes(implementer));
  assert.equal((await waiting.stop("SIGTERM")).code, 143);
  const { run_id } = JSON.parse(
    waiting.output.stderr.trim().split("\n").at(-1)!,
  );
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f), runId: run_id }),
  );
  assert.deepEqual(summary.interrupted, { total_cost_usd: 0.5 });
  assert.equal(summary.recorded_runs, null);
});
