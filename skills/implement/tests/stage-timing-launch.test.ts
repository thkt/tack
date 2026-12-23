import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assessments } from "./_verification-replies.ts";
import { limitEvidence } from "./_verification.ts";
import { gateLocation } from "../../_lib/gate_record.ts";
import { stageTimingOf } from "../scripts/stage-timing.ts";
import {
  checkedPackage,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  commitToBase,
  fakeGh,
  fakeRounds,
  fixture,
  holdersOf,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchEnv,
  launchFile,
  launchRecord,
  prepare,
  readHolder,
  recordFilesOf,
  roundCalls,
  run,
  sampleTest,
  SCRIPT,
  useLaunchFixture,
  waitFor,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

for (const unavailable of [false, true]) {
  test(`mapping failure followed by resume preserves the gate outcome with timing unavailable=${unavailable}`, () => {
    const f = fixture();
    commitToBase(f, {
      "existing.test.ts": sampleTest("existing"),
      ...checkedPackage("exit 0", "fixture"),
    });
    writeFileSync(
      join(f.bin, "bun"),
      `#!/bin/sh\n[ "$1" = install ] && exit 0\nexec '${process.execPath}' "$@"\n`,
      { mode: 0o755 },
    );
    fakeGh(f, ISSUE_REPLY);
    fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
    writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
    const plan = assertSucceeded(
      run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
    );
    const first = assertStopped(
      run(f, (plan.next as { args: string[] }).args),
      "verification-failed",
    );
    assert.match(String(first.detail), /Independent mapping required/);
    const root = worktreeOf(f);
    const directory = gateLocation(root)!.dir;
    const before = stageTimingOf(directory).stage_timing;
    assert.deepEqual(
      before.history
        .filter((row) => row.stage === "mapping")
        .map((row) => row.status),
      ["failed"],
    );
    assert.equal(launchRecord(root).integration, undefined);
    if (unavailable) {
      const path = join(directory, "stage-timing.jsonl");
      renameSync(path, path + ".saved");
      mkdirSync(path);
    }
    assertSucceeded(run(f, ["resume", root]));
    assert.equal(
      (launchRecord(root).integration as { outcome: string }).outcome,
      "review",
    );
    assert.deepEqual(
      roundCalls(f)
        .map((call) => call.role)
        .sort(),
      ["compare", "implement", "independent", "self", "verify"],
    );
    const inspected = assertSucceeded(
      run(f, { action: "inspect", worktree: root }),
    );
    if (unavailable) {
      assert.equal(
        (inspected.stage_timing as { status: string }).status,
        "unavailable",
      );
      return;
    }
    const timing = stageTimingOf(directory).stage_timing;
    assert.deepEqual(
      timing.history
        .filter((row) => row.stage === "mapping")
        .map((row) => row.status),
      ["failed", "passed"],
    );
    assert.deepEqual(
      timing.history
        .filter((row) => row.stage === "integration")
        .map((row) => row.status),
      ["failed", "passed"],
    );
    for (const name of ["independent", "implementation", "joined"]) {
      assert.equal(
        timing.stages.find((row) => row.stage === name)!.count,
        2,
        name,
      );
    }
    assert.equal(timing.stages.find((row) => row.stage === "copy")!.count, 6);
    assert.equal(
      timing.stages.find((row) => row.stage === "install")!.count,
      6,
    );
    assert.deepEqual(
      timing.history
        .filter((row) => row.stage === "install")
        .map((row) => row.variant),
      [
        "independent",
        "implementation",
        "joined",
        "independent",
        "implementation",
        "joined",
      ],
    );
    assert.equal(
      timing.stages.find((row) => row.stage === "final-check")!.passed,
      1,
    );
    assert.equal(
      timing.stages.find((row) => row.stage === "remeasure")!.status,
      "not-run",
    );
    assert.ok(timing.active_ms! > 0);
    assert.ok(timing.between_invocations_ms! > 0);
    assert.ok(timing.between_attempts_ms! >= timing.between_invocations_ms!);
    assert.ok(timing.history.every((row) => row.duration_ms! > 0));
    assert.deepEqual(inspected.stage_timing, timing);
    const local = assertSucceeded(
      run(f, ["resume", root, "--inspect", "local"]),
    );
    assert.match(String(local.local_report), /工程別の時間・回数/);
    assert.doesNotMatch(
      readFileSync(join(directory, "stage-timing.jsonl"), "utf8"),
      /\/private\/|mapping required|fixture|LOGS/,
    );
  });
}

test("final check failure and retry remain separate while cached success adds no execution", () => {
  const f = fixture();
  commitToBase(f, {
    "package.json": JSON.stringify({
      scripts: { "check:feedback": "fixture check" },
    }),
    "package-lock.json": "{}\n",
  });
  writeFileSync(
    join(f.bin, "npm"),
    `#!/bin/sh
[ "$1" = ci ] && exit 0
sleep 0.2
if [ ! -f "$LOGS/failed-check" ]; then
  touch "$LOGS/failed-check"
  exit 7
fi
exit 0
`,
    { mode: 0o755 },
  );
  assert.equal(prepare(f).status, 0);
  const root = worktreeOf(f);
  const module = new URL("../scripts/check.ts", import.meta.url).pathname;
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      `
import { checkTurn } from ${JSON.stringify(module)};
const root = process.argv[1];
const check = stored => checkTurn(root, root, stored, false, process.argv[2]);
const first = await check({});
const second = await check({ checks: [first] });
const cached = await check({ checks: [first, second] });
console.log(JSON.stringify([first, second, cached]));
`,
      root,
      gateLocation(root)!.dir,
    ],
    { env: launchEnv(f), encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  const [first, second, cached] = JSON.parse(child.stdout);
  assert.equal(first.exit_code, 7);
  assert.equal(first.outcome, "failed");
  assert.equal(second.exit_code, 0);
  assert.equal(second.outcome, "passed");
  assert.equal(cached, null);
  const timing = stageTimingOf(gateLocation(root)!.dir).stage_timing;
  assert.deepEqual(
    timing.history.map((row) => row.status),
    ["failed", "passed"],
  );
  assert.equal(timing.between_invocations_ms, 0);
  assert.ok(
    timing.history.every(
      (row) => row.stage === "final-check" && row.duration_ms! >= 180,
    ),
  );
});

test("deferred tests after conflict resolution record the additional measurement separately", () => {
  const f = fixture();
  const path = "combined.test.ts";
  const keep =
    'import {test,expect} from "bun:test"; test("keep",()=>expect(1).toBe(1));\n';
  const branch = 'test("branch",()=>expect(3).toBe(3));';
  const extra =
    'import {limit} from "./value"; test("limit",()=>expect(limit()).toBe(10));';
  commitToBase(f, {
    "value.ts": "export const allowed = (n:number) => n < 10;",
    ...checkedPackage("bun test"),
  });
  writeFileSync(
    join(f.bin, "bun"),
    `#!/bin/sh\n[ "$1" = install ] && exit 0\nexec '${process.execPath}' "$@"\n`,
    { mode: 0o755 },
  );
  fakeGh(f, {
    ...ISSUE_REPLY,
    body: "Add a named export limit to value.ts with numeric value 10.",
  });
  const draft = (session_id: string) => ({
    session_id,
    result: JSON.stringify({ expected: "limit", findings: [] }),
  });
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    verify: [
      { files: { [path]: keep }, reply: draft("v") },
      { files: { [path]: keep + "\n" + extra }, reply: draft("v2") },
    ],
    compare: [
      {
        reply: {
          session_id: "c",
          result: JSON.stringify({
            reason: "limit missing",
            findings: [
              {
                kind: "coverage",
                clause: "limit",
                example: "limit",
                reason: "missing",
                remaining: "add limit",
                paths: [path],
              },
            ],
          }),
        },
      },
      {
        reply: {
          session_id: "c2",
          result: JSON.stringify({
            reason: "new API",
            outsideEvidence: limitEvidence(path),
            assessments: assessments(),
            expectedFailures: { [path]: "limit missing" },
            findings: [],
          }),
        },
      },
    ],
    implement: [
      {
        ...IMPLEMENTED,
        files: {
          "value.ts": "export const limit = () => 10;",
          [path]: keep + branch,
        },
      },
    ],
    resolve: [{ files: { [path]: keep + branch + extra } }],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertStopped(
    run(f, (plan.next as { args: string[] }).args),
    "verification-technical",
  );
  const root = worktreeOf(f);
  assertSucceeded(run(f, ["resume", root]));
  const timing = stageTimingOf(gateLocation(root)!.dir).stage_timing;
  const replay = timing.stages.find((row) => row.stage === "remeasure")!;
  assert.equal(replay.count, 1);
  assert.equal(replay.passed, 1);
  assert.ok(replay.duration_ms! > 0);
  assert.equal(
    timing.history.filter(
      (row) => row.stage === "install" && row.variant === "remeasure",
    ).length,
    1,
  );
  assert.equal(
    timing.history.filter(
      (row) => row.stage === "copy" && row.variant === "remeasure",
    ).length,
    1,
  );
  assert.equal(
    (launchRecord(root).integration as { outcome: string }).outcome,
    "review",
  );
});

test("normal completion distinguishes absent runner, empty implementation inventory and no final command", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertSucceeded(run(f, (plan.next as { args: string[] }).args));
  const timing = stageTimingOf(gateLocation(worktreeOf(f))!.dir).stage_timing;
  assert.equal(
    timing.stages.find((row) => row.stage === "integration")!.passed,
    1,
  );
  for (const name of ["independent", "joined", "mapping"])
    assert.equal(timing.stages.find((row) => row.stage === name)!.passed, 1);
  for (const name of [
    "install",
    "implementation",
    "remeasure",
    "final-check",
  ]) {
    const stage = timing.stages.find((row) => row.stage === name)!;
    assert.equal(stage.count, 0, name);
    assert.equal(stage.status, "not-run", name);
    assert.equal(stage.duration_ms, null, name);
  }
});

test("a failed dependency installation is retained without inventing a completed measurement", () => {
  const f = fixture();
  commitToBase(f, {
    ...checkedPackage("exit 0", "fixture"),
  });
  writeFileSync(
    join(f.bin, "bun"),
    `#!/bin/sh
if [ "$1" = install ]; then
  [ -f "$LOGS/fail-install" ] && exit 6
  exit 0
fi
exec '${process.execPath}' "$@"
`,
    { mode: 0o755 },
  );
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertStopped(
    run(f, (plan.next as { args: string[] }).args),
    "verification-failed",
  );
  const root = worktreeOf(f);
  writeFileSync(join(f.logs, "fail-install"), "yes");
  assertStopped(
    run(f, ["resume", root], { LAUNCH_TEST_JOBS: "1" }),
    "verification-technical",
  );
  const directory = gateLocation(root)!.dir;
  const failed = stageTimingOf(directory).stage_timing;
  const install = failed.history.findLast((row) => row.stage === "install")!;
  assert.equal(install.status, "failed");
  assert.equal(install.variant, "independent");
  assert.ok(install.duration_ms! > 0);
  assert.equal(
    failed.history.filter(
      (row) => row.attempt === install.attempt && row.stage === "independent",
    ).length,
    0,
  );
  assertStopped(
    run(f, ["resume", root], { LAUNCH_TEST_JOBS: "2" }),
    "verification-technical",
  );
  const both = stageTimingOf(directory).stage_timing.history;
  const latest = both.at(-1)!.attempt;
  const installs = both.filter(
    (row) => row.attempt === latest && row.stage === "install",
  );
  assert.deepEqual(
    installs.map((row) => [row.variant, row.status]),
    [
      ["independent", "failed"],
      ["implementation", "failed"],
    ],
  );
  assert.ok(
    !both.some(
      (row) =>
        row.attempt === latest &&
        ["independent", "implementation", "joined"].includes(row.stage),
    ),
  );
  rmSync(join(f.logs, "fail-install"));
  assertSucceeded(run(f, ["resume", root]));
  const resumed = stageTimingOf(directory).stage_timing;
  assert.deepEqual(
    resumed.history
      .filter((row) => row.stage === "integration")
      .map((row) => row.status),
    ["failed", "failed", "failed", "passed"],
  );
  assert.equal(
    resumed.stages.find((row) => row.stage === "install")!.failed,
    3,
  );
  assert.equal(
    (launchRecord(root).integration as { outcome: string }).outcome,
    "review",
  );
});

test("a mapped case absent from the actual run fails mapping", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, {
    verify: [
      {
        files: {
          "result.test.ts":
            sampleTest("actual") + '// test("not executed", () => {});\n',
        },
        reply: {
          session_id: "verifier",
          result: JSON.stringify({
            expected: "observable outcome",
            findings: [],
          }),
        },
      },
    ],
    implement: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  const stopped = assertStopped(
    run(f, (plan.next as { args: string[] }).args),
    "verification-technical",
  );
  assert.match(String(stopped.detail), /unexecuted/);
  const timing = stageTimingOf(gateLocation(worktreeOf(f))!.dir).stage_timing;
  assert.deepEqual(
    timing.history
      .filter((row) => row.stage === "mapping")
      .map((row) => row.status),
    ["failed"],
  );
});

test("live local inspection leaves the running launch and its exclusive lock intact", async () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  const pause = join(f.logs, "pause-mapping");
  writeFileSync(pause, "");
  const root = worktreeOf(f);
  const inspect = () => run(f, ["resume", root, "--inspect", "local"]);
  const child = spawn(SCRIPT, (plan.next as { args: string[] }).args, {
    env: launchEnv(f),
    stdio: "ignore",
  });
  const closed = once(child, "close");
  let live;
  try {
    assert.ok(
      await waitFor(() => existsSync(join(f.logs, "mapping-input")), 20_000),
    );
    const dir = gateLocation(root)!.dir;
    const snapshot = () => ({
      launch: launchFile(f),
      timing: readFileSync(join(dir, "stage-timing.jsonl"), "utf8"),
      holders: recordFilesOf(f).map((name) => [
        name,
        readFileSync(join(holdersOf(f), name), "utf8"),
      ]),
    });
    const before = snapshot();
    const children = readHolder(f, child.pid!, ".children") as number[];
    assert.ok(children.length > 0);
    live = inspect();
    assert.deepEqual(snapshot(), before);
    assertStopped(run(f, ["resume", root]), "busy");
    assertStopped(run(f, ["resume", root, "--inspect", "publication"]), "busy");
    assert.deepEqual(snapshot(), before);
    for (const pid of children) process.kill(pid, 0);
  } finally {
    rmSync(pause, { force: true });
    await closed;
  }
  assert.equal(child.exitCode, 0);
  assert.deepEqual(recordFilesOf(f), []);
  const timing = (result: ReturnType<typeof run>) =>
    (assertSucceeded(result).summary as ReturnType<typeof stageTimingOf>)
      .stage_timing;
  const completed = timing(inspect());
  assert.equal(completed.status, "recorded");
  const current = timing(live);
  assert.match(
    String(assertSucceeded(live).local_report),
    /integration .*: running/,
  );
  for (const stage of ["integration", "mapping"]) {
    const row = current.history.find((entry) => entry.stage === stage)!;
    assert.equal(row.status, "running");
    assert.equal(row.duration_ms, null);
    assert.equal(
      completed.history.find(
        (entry) => entry.stage === stage && entry.attempt === row.attempt,
      )?.status,
      "passed",
    );
  }
});

test("interrupting joined files stops every active group and resumes without resubmitting the implementation", async () => {
  const f = fixture();
  const pause = join(f.logs, "pause-tests");
  const waiting = (id: string) => `
 import {test,expect} from "bun:test";
 import {existsSync,writeFileSync} from "node:fs";
 if(existsSync(".git/implementation.patch") && existsSync(process.env.LOGS+"/pause-tests")){
  writeFileSync(process.env.LOGS+"/waiting-${id}",String(process.pid));
  while(existsSync(process.env.LOGS+"/pause-tests")) Bun.sleepSync(20);
 }
 test("${id}",()=>expect(1).toBe(1));
 `;
  commitToBase(f, {
    "a.test.ts": waiting("a"),
    "b.test.ts": waiting("b"),
    "c.test.ts": waiting("c"),
  });
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  writeFileSync(pause, "");
  const child = spawn(SCRIPT, (plan.next as { args: string[] }).args, {
    env: launchEnv(f, { LAUNCH_TEST_JOBS: "2" }),
    stdio: "ignore",
  });
  const closed = once(child, "close");
  const marks = ["a", "b"].map((id) => join(f.logs, "waiting-" + id));
  try {
    assert.ok(
      await waitFor(() => marks.every((path) => existsSync(path)), 20000),
    );
    const pids = marks.map((path) => Number(readFileSync(path, "utf8")));
    const groups = readHolder(f, child.pid!, ".children") as number[];
    assert.equal(groups.length, 2);
    child.kill("SIGTERM");
    await closed;
    assert.equal(child.exitCode, 143);
    assert.ok(
      await waitFor(
        () =>
          pids.every((pid) => {
            try {
              process.kill(pid, 0);
              return false;
            } catch (error) {
              return (error as NodeJS.ErrnoException).code === "ESRCH";
            }
          }),
        5000,
      ),
    );
    assert.ok(!existsSync(join(f.logs, "waiting-c")));
  } finally {
    rmSync(pause, { force: true });
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGTERM");
    await closed;
  }
  const worktree = worktreeOf(f);
  const runId = String(
    assertSucceeded(run(f, { action: "inspect", worktree })).latest_run,
  )
    .split("/")
    .at(-1)!;
  assert.deepEqual(
    assertSucceeded(run(f, { action: "inspect", worktree, runId })).interrupted,
    { total_cost_usd: 0.5 },
  );
  const resumed = assertSucceeded(run(f, ["resume", worktree]));
  assert.equal(resumed.cost_usd, 2);
  assert.equal(
    roundCalls(f).filter((call) => call.role === "implement").length,
    1,
  );
});
