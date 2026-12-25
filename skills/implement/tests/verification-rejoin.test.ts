/// <reference types="node" />
import { gateLocation } from "../../_lib/gate_record.ts";
import { stageTimingOf } from "../scripts/stage-timing.ts";
import { realGit } from "../../_lib/tests/_real-git.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  replayFixture,
  run,
  worktreeOf,
  checkedPackage,
  REJECTED,
  REPAIRED,
  judging,
  allStates,
  type Turn,
  type Fixture,
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeRounds,
  git,
  IMPLEMENTED,
  interceptGit,
  ISSUE_REPLY,
  launchRecord,
  useLaunchFixture,
  roundWorker,
  assertNoReview,
} from "./_launch-fixture.ts";
import { readLog } from "./_verification-workers.ts";
import { verified } from "./_verification-replies.ts";
import { setup, boundary, limitSource } from "./_verification.ts";

useLaunchFixture();
const allSides = ["implementation", "independent", "joined"];
const observations = (f: Fixture) =>
  readLog(f, "observations").trim().split("\n");
const referencesOf = (f: Fixture) =>
  JSON.parse(readLog(f, "mapping-input")).references;
const observedFiles = {
  "observe.test.ts":
    sampleTest("observe") +
    `
      import { appendFileSync, existsSync } from "node:fs";
      const side=existsSync(".git/implementation.patch")?"joined":existsSync("CHANGE.md")?"implementation":"independent";
      appendFileSync(process.env.LOGS + "/observations", side+"\\n");
    `,
};
const interruptedMapping = replayFixture(() => {
  const { f, start } = setup({}, false, ISSUE_REPLY.body, observedFiles);
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  assertStopped(start(), "verification-failed");

  return f;
});

for (const [mode, rerun] of [
  ["unchanged", ["joined"]],
  ["implementation", ["implementation", "joined"]],
  ["environment", ["implementation", "independent", "joined"]],
] as const) {
  test(
    "mapping resume reruns joined tests and reuses only intact baselines: " +
      mode,
    () => {
      const f = interruptedMapping();
      const references = referencesOf(f);
      assert.deepEqual(observations(f).sort(), allSides);
      if (mode === "implementation") {
        const path = references[mode].file;
        const runs = JSON.parse(readFileSync(path, "utf8"));
        runs[0].output = "altered";
        writeFileSync(path, JSON.stringify(runs, null, 2) + "\n");
      }
      assertSucceeded(
        run(
          f,
          ["resume", worktreeOf(f)],
          mode === "environment" ? { CHANGED_TEST_INPUT: "yes" } : {},
        ),
      );
      assert.deepEqual(observations(f).slice(3).sort(), rerun);
      const current = referencesOf(f);
      for (const side of allSides) {
        assert.notEqual(current[side].file, references[side].file);
        assert.equal(
          JSON.parse(readFileSync(current[side].file, "utf8")).some(
            (file: { path: string }) => file.path === "observe.test.ts",
          ),
          true,
        );
      }
    },
  );
}

test("continue resumes integration without repeating work or resolving the same conflict", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const independent = boundary;
  const { start, resume, f, roles, worktree } = setup({
    verify: [{ files: { [path]: independent }, reply: verified }],
    implement: [
      {
        ...IMPLEMENTED,
        files: { [path]: original, "value.ts": "export const limit = 9;" },
      },
    ],
    resolve: [{ files: { [path]: independent + '\ntest("branch",()=>{});' } }],
    continue: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
  });
  writeFileSync(join(f.logs, "interrupt-mapping"), "continue");
  assertStopped(start(), "verification-failed");
  assert.ok(launchRecord(worktree).pending_turn);
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(roles().filter((r) => r === "continue").length, 1);
  assert.equal(launchRecord(worktree).pending_turn, undefined);
});

const sameTree = {
  ...IMPLEMENTED,
  files: { "result.test.ts": sampleTest("verify 0") },
};
test("identical tracked trees still expose a case lost only in the joined checkout", () => {
  const { start, roles } = setup(
    { implement: [sameTree] },
    false,
    ISSUE_REPLY.body,
    {
      "existing.test.ts": `import { existsSync } from "node:fs";
      import { test } from "bun:test";
      test("always", () => {});
      if (!existsSync(".git/implementation.patch")) test("lost", () => {});`,
    },
  );
  const stop = assertStopped(start(), "verification-technical");
  assert.match(String(stop.detail), /existing.test.ts.*lost/);
  assertNoReview(roles());
});

function repairRun(repair: Turn) {
  const second = (side: string) => ({
    reply: judging(
      side + "-2",
      allStates(repair.change ? "fixed" : "withdrawn"),
    ),
  });
  return setup(
    {
      implement: [sameTree],
      self: [REJECTED.self as Turn, second("self")],
      independent: [REJECTED.independent as Turn, second("ind")],
      repair: [repair],
    },
    false,
    ISSUE_REPLY.body,
    observedFiles,
  );
}

test("repair without edits repeats mapping and both reviews", () => {
  const { start, f, roles } = repairRun({ reply: REPAIRED.reply });
  roundWorker(f, { mapping: 'fs.appendFileSync(logs+"/mappings", "run\\n");' });
  assertSucceeded(start());
  assert.equal(readLog(f, "mappings"), "run\nrun\n");
  assert.equal(observations(f).filter((side) => side === "joined").length, 2);
  for (const role of ["self", "independent"])
    assert.equal(roles().filter((r) => r === role).length, 2);
});

test("repair resumes its pending integration before the next review", () => {
  const { start, resume, f, roles, worktree } = repairRun(REPAIRED);
  writeFileSync(join(f.logs, "interrupt-mapping"), "repair");
  assertStopped(start(), "verification-failed");
  assert.ok(launchRecord(worktree).pending_turn);
  assert.deepEqual(observations(f).sort(), [
    "implementation",
    "implementation",
    "independent",
    "joined",
    "joined",
  ]);
  assertSucceeded(resume());
  assert.deepEqual(observations(f).slice(5), ["joined"]);
  assert.equal(roles().filter((r) => r === "repair").length, 1);
  assert.equal((launchRecord(worktree).repairs as unknown[]).length, 1);
  assert.equal(launchRecord(worktree).pending_turn, undefined);
});

function conflictingTests(files?: Record<string, string>) {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0",()=>{});';
  return {
    path,
    original,
    merged,
    ...setup(
      {
        implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
        resolve: [{ files: { [path]: merged } }],
      },
      false,
      ISSUE_REPLY.body,
      files,
    ),
  };
}
test("a resolved copy survives interruption before mapping without requesting another solution", () => {
  const { path, original, merged, start, resume, f, read } = conflictingTests();
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  assertStopped(start(), "verification-failed");
  assert.equal(read(path), original);
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

test("removing the required project command during repair cannot turn a join into check evidence", () => {
  const { start, roles, worktree } = setup(
    {
      verify: [{ acceptance: true, reply: verified }],
      continue: [
        {
          ...IMPLEMENTED,
          files: { "value.ts": limitSource, "package.json": "{}" },
        },
      ],
    },
    true,
  );
  assertStopped(start(), "check-unverified");
  assert.equal(launchRecord(worktree).checks, undefined);
  assertNoReview(roles());
});

test("a replaced commit gets a standalone integration without rerunning implementation", () => {
  const { start, resume, worktree, roles } = setup({
    self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
    independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
  });
  assertSucceeded(start());
  const previous = launchRecord(worktree).integration;
  writeFileSync(join(worktree, "CHANGE.md"), "replacement\n");
  git(worktree, "commit", "--amend", "-am", "replacement");
  const result = assertSucceeded(resume());
  assert.equal((result.steps as { action: string }[])[0].action, "integrate");
  assert.notDeepEqual(launchRecord(worktree).integration, previous);
  assert.equal(roles().filter((r) => r === "implement").length, 1);
});

test("interruption just after applying the resolution does not apply it twice", () => {
  const { path, merged, start, resume, f, worktree, read } = conflictingTests();
  interceptGit(
    f,
    `if [ "$1" = apply ] && [ "$3" = - ] && [ "$PWD" = '${worktree}' ]; then '${realGit}' "$@" && exit 1; fi`,
  );
  assertStopped(start(), "verification-failed");
  assert.equal(read(path), merged);
  assert.equal(launchRecord(worktree).integration, undefined);
  interceptGit(f, "");
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

for (const keep of [true, false]) {
  test(
    "after a repository check failure, remeasure edited joined tests: " +
      (keep ? "preserve repair" : "reject lost case"),
    () => {
      const path = "result.test.ts";
      const fixed = sampleTest("acceptance");
      const { start, read, worktree } = setup(
        {
          verify: [
            {
              files: { [path]: 'const workerPath = "/local/only";\n' + fixed },
              reply: verified,
            },
          ],
          continue: [
            {
              ...IMPLEMENTED,
              files: { [path]: keep ? fixed : sampleTest("different") },
            },
          ],
        },
        true,
        ISSUE_REPLY.body,
        checkedPackage("! grep -q workerPath result.test.ts"),
      );
      if (!keep) {
        const failure = assertStopped(start(), "verification-technical");
        assert.match(String(failure.detail), /acceptance/);
        return;
      }
      assertSucceeded(start());
      assert.equal(read(path), fixed);
      const checks = launchRecord(worktree).checks as { outcome: string }[];
      assert.deepEqual(
        checks.map((c) => c.outcome),
        ["failed", "passed"],
      );
    },
  );
}

test("format a conflict resolution before measuring and applying it", () => {
  const { start, read, path } = conflictingTests({
    "package.json": JSON.stringify({
      scripts: {
        format: "bun fmt --no-script .",
        "format:check": "bun run format --check",
      },
    }),
  });
  assertSucceeded(start());
  assert.equal(
    read(path),
    'import test from "node:test";\ntest("branch", () => {});\ntest("verify 0", () => {});\n',
  );
});

test("a successful static check cannot change the joined tests before measurement", () => {
  const files = checkedPackage("exit 0");
  const manifest = JSON.parse(files["package.json"]);
  manifest.scripts["check:static"] = "echo '// edited' >> result.test.ts";
  files["package.json"] = JSON.stringify(manifest);
  const { start, roles, worktree } = setup({}, true, ISSUE_REPLY.body, files);
  const stop = assertStopped(start(), "verification-failed");
  assert.match(String(stop.detail), /Static check changed the copy or handoff/);
  const timing = stageTimingOf(gateLocation(worktree)!.dir).stage_timing;
  const copies = timing.stages.find((row) => row.stage === "copy")!.count;
  assert.ok(
    copies >= 1 && copies <= 2,
    "Only the joined copy and an optional early copy are needed",
  );
  assertNoReview(roles());
});

test("static failures are repaired before any comparison test runs", () => {
  const files = checkedPackage("exit 0");
  const manifest = JSON.parse(files["package.json"]);
  manifest.scripts["check:static"] =
    'echo static >> "$LOGS/order"; test -f fixed';
  const { f, start, read } = setup(
    { continue: [{ ...IMPLEMENTED, files: { fixed: "yes" } }] },
    true,
    ISSUE_REPLY.body,
    {
      ...files,
      "package.json": JSON.stringify(manifest),
      "observe.test.ts":
        sampleTest("order") +
        'require("node:fs").appendFileSync(process.env.LOGS+"/order","test\\n");',
    },
  );
  assertSucceeded(start());
  assert.equal(read("fixed"), "yes");
  assert.deepEqual(
    readFileSync(join(f.logs, "order"), "utf8").trim().split("\n"),
    ["static", "static", "test", "test", "test"],
  );
});

test("a red base file is remeasured while green siblings survive scheduler changes", () => {
  const { f, start, resume } = setup(
    {
      verify: [
        {
          files: {
            "limit.test.ts":
              boundary +
              '\nrequire("node:fs").appendFileSync(process.env.LOGS+"/limit","run\\n");',
          },
          reply: verified,
        },
      ],
      implement: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
    },
    false,
    ISSUE_REPLY.body,
    { ...observedFiles, "value.ts": "export const limit = 9;" },
  );
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  assertStopped(start({ LAUNCH_TEST_JOBS: "2" }), "verification-failed");
  assertSucceeded(resume());
  assert.deepEqual(observations(f).sort(), [
    "implementation",
    "independent",
    "joined",
    "joined",
  ]);
  assert.equal(readLog(f, "limit").trim().split("\n").length, 4);
});

test("joined tests run in their own copy even when only independent tests change", () => {
  const { f, start } = setup(
    { implement: [{ ...IMPLEMENTED, change: false }] },
    false,
    ISSUE_REPLY.body,
    observedFiles,
  );
  assertSucceeded(start());
  const runs = observations(f);
  assert.equal(runs.length, 3);
  assert.equal(runs.filter((side) => side === "joined").length, 1);
});

test("an interrupted join resumes completed files but reruns the interrupted file", () => {
  const { f, start, resume } = setup({}, false, ISSUE_REPLY.body, {
    ...observedFiles,
    "z.test.ts":
      sampleTest("retry") +
      `
    import { appendFileSync, existsSync } from "node:fs";
    if(existsSync(".git/implementation.patch")) {
      const file = process.env.LOGS + "/attempts";
      const first = !existsSync(file);
      appendFileSync(file, "attempt\\n");
      if (first) process.kill(process.pid, "SIGKILL");
    }`,
  });
  const failure = assertStopped(
    start({ LAUNCH_TEST_JOBS: "1" }),
    "verification-technical",
  );
  assert.match(String(failure.detail), /z.test.ts.*SIGKILL/);
  assertSucceeded(resume());
  assert.equal(readLog(f, "attempts"), "attempt\nattempt\n");
  assert.deepEqual(observations(f).sort(), allSides);
});
