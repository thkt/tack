import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { draft } from "../verification/fixtures/replies.ts";

import { gateLocation } from "../../../_lib/gate.ts";
import { stageTimingOf } from "../../scripts/timing.ts";
import {
  CLEAN_RUN,
  assertStopped,
  assertSucceeded,
  fakeGh,
  fakeRounds,
  fixture,
  ISSUE_REPLY,
  launchFile,
  roundCalls,
  run,
  useLaunchFixture,
  planFor,
  worktreeOf,
} from "../fixtures/launcher.ts";
import {
  holdersOf,
  readHolder,
  recordFilesOf,
  spawnLaunch,
  assertAllEnded,
  waitFor,
} from "../fixtures/process.ts";

useLaunchFixture();

test("live local inspection leaves the running launch and its exclusive lock intact", async () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, {
    ...CLEAN_RUN,
    verify: [
      {
        files: {
          "wait.test.ts": `import {test,expect} from "bun:test";if(require("node:fs").existsSync("CHANGE.md")){require("node:fs").writeFileSync(process.env.LOGS+"/ready","");while(require("node:fs").existsSync(process.env.LOGS+"/pause-tests"))Bun.sleepSync(20)}test("ready",()=>expect(1).toBe(1));`,
        },
        reply: draft("v", "ready"),
      },
    ],
  });
  const args = planFor(f);
  const pause = join(f.logs, "pause-tests");
  writeFileSync(pause, "");
  const root = worktreeOf(f);
  const inspect = () => run(f, ["resume", root, "--inspect", "local"]);
  await using launch = spawnLaunch(f, args);
  let live;
  try {
    assert.ok(await waitFor(() => existsSync(join(f.logs, "ready")), 20_000));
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
    const children = readHolder(f, launch.pid, ".children") as number[];
    assert.ok(children.length > 0);
    live = inspect();
    assert.deepEqual(snapshot(), before);
    assertStopped(run(f, ["resume", root]), "busy");
    assertStopped(run(f, ["resume", root, "--inspect", "publication"]), "busy");
    assert.deepEqual(snapshot(), before);
    for (const pid of children) process.kill(pid, 0);
  } finally {
    rmSync(pause, { force: true });
  }
  assert.equal((await launch.closed).code, 0);
  assert.deepEqual(recordFilesOf(f), []);
  const timing = (result: ReturnType<typeof run>) =>
    (assertSucceeded(result).summary as ReturnType<typeof stageTimingOf>)
      .stage_timing;
  const completed = timing(inspect());
  assert.equal(completed.status, "recorded");
  const current = timing(live);
  for (const stage of ["acceptance"]) {
    const row = current.history.find((entry) => entry.stage === stage)!;
    assert.equal(row.status, "unfinished");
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
 if(existsSync("CHANGE.md")  && existsSync(process.env.LOGS+"/pause-tests")){
  writeFileSync(process.env.LOGS+"/waiting-${id}",String(process.pid));
  while(existsSync(process.env.LOGS+"/pause-tests")) Bun.sleepSync(20);
 }
 test("${id}",()=>expect(1).toBe(1));
 `;
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, {
    ...CLEAN_RUN,
    verify: [
      {
        files: {
          "a.test.ts": waiting("a"),
          "b.test.ts": waiting("b"),
          "c.test.ts": waiting("c"),
        },
        reply: draft("v", "waiting"),
      },
    ],
  });
  const args = planFor(f);
  writeFileSync(pause, "");
  await using launch = spawnLaunch(f, args, { env: { LAUNCH_TEST_JOBS: "2" } });
  const marks = ["a", "b"].map((id) => join(f.logs, "waiting-" + id));
  try {
    assert.ok(
      await waitFor(() => marks.every((path) => existsSync(path)), 20000),
    );
    const pids = marks.map((path) => Number(readFileSync(path, "utf8")));
    const groups = readHolder(f, launch.pid, ".children") as number[];
    assert.equal(groups.length, 2);
    assert.equal((await launch.stop("SIGTERM")).code, 143);
    await assertAllEnded(() => pids);
    assert.ok(!existsSync(join(f.logs, "waiting-c")));
  } finally {
    rmSync(pause, { force: true });
    await launch.stop("SIGTERM");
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
