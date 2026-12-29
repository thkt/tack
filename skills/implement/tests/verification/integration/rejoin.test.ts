import { gateLocation } from "../../../../_lib/gate.ts";
import { integrateCopy } from "../../../scripts/verification/join.ts";
import { pendingWork, preparedAt } from "../../../scripts/launch/state.ts";
import { resumePlan } from "../../../scripts/workflow.ts";
import { stageTimingOf } from "../../../scripts/timing.ts";
import { realGit } from "../../../../_lib/tests/fixtures/git.ts";
import assert from "node:assert/strict";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  commitToBase,
  fixture,
  fakeGh,
  prepareVerification,
  replayFixture,
  rewriteLaunch,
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
  resolution,
  ISSUE_REPLY,
  launchPathOf,
  launchRecord,
  useLaunchFixture,
  roundWorker,
  assertNoReview,
} from "../../fixtures/launcher.ts";
import { readLog } from "../fixtures/workers.ts";
import { verified } from "../fixtures/replies.ts";
import {
  verificationRun,
  setup,
  boundary,
  limitSource,
} from "../fixtures/setup.ts";

useLaunchFixture();
const allSides = ["implementation", "independent", "joined"];
const observations = (f: Fixture) =>
  readLog(f, "observations").trim().split("\n");
const runPathsOf = (f: Fixture) => JSON.parse(readLog(f, "mapping-runs"));
const observedFiles = {
  "observe.test.ts":
    sampleTest("observe") +
    `
      import { appendFileSync, existsSync } from "node:fs";
      const side=existsSync(".git/implementation.patch")?"joined":existsSync("CHANGE.md")?"implementation":"independent";
      appendFileSync(process.env.LOGS + "/observations", side+"\\n");
    `,
};
const changedObserver = {
  "observe.test.ts":
    observedFiles["observe.test.ts"] + '\ntest("added",()=>{});',
};
const interruptedMapping = replayFixture(() => {
  const { f, start } = setup(
    { implement: [{ ...IMPLEMENTED, files: changedObserver }] },
    false,
    ISSUE_REPLY.body,
    observedFiles,
  );
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  assertStopped(start(), "verification-failed");

  return f;
});

for (const mode of ["unchanged", "implementation", "environment"]) {
  test("mapping resume remeasures all three copies: " + mode, () => {
    const f = interruptedMapping();
    const references = runPathsOf(f);
    const gate = dirname(launchPathOf(f));
    const copies = () =>
      stageTimingOf(gate).stage_timing.history.filter(
        (row) => row.stage === "copy",
      );
    const before = copies().length;
    assert.deepEqual(observations(f).sort(), allSides);
    if (mode === "implementation") {
      const path = references[mode];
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
    assert.deepEqual(observations(f).slice(3).sort(), allSides);
    assert.deepEqual(
      copies()
        .slice(before)
        .map((row) => String(row.variant))
        .sort(),
      allSides,
    );
    const current = runPathsOf(f);
    for (const side of allSides) {
      assert.notEqual(current[side], references[side]);
      assert.equal(
        JSON.parse(readFileSync(current[side], "utf8")).some(
          (file: { path: string }) => file.path === "observe.test.ts",
        ),
        true,
      );
    }
  });
}

test("continue resumes integration without repeating work or resolving the same conflict", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const { start, resume, f, roles, worktree } = setup({
    verify: [{ files: { [path]: boundary }, reply: verified }],
    implement: [
      {
        ...IMPLEMENTED,
        files: { [path]: original, "value.ts": "export const limit = 9;" },
      },
    ],
    resolve: [
      resolution(path, original, boundary + '\ntest("branch",()=>{});'),
    ],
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
  const files = {
    "existing.test.ts": `import { existsSync } from "node:fs";
      import { test } from "bun:test";
      test("always", () => {});
      if (!existsSync(".git/implementation.patch")) test("lost", () => {});`,
  };
  const { start, roles } = setup({
    implement: [{ ...IMPLEMENTED, change: false, files }],
    verify: [{ files, reply: verified }],
  });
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
      implement: [
        { ...sameTree, files: { ...sameTree.files, ...changedObserver } },
      ],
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

test("repair resumes its pending integration before the next review", async () => {
  const { start, resume, f, roles, worktree } = repairRun(REPAIRED);
  writeFileSync(join(f.logs, "interrupt-mapping"), "repair");
  assertStopped(start(), "verification-failed");
  const { launch, stored } = preparedAt(worktree)!;
  const saved = stored.pending_turn as { implemented: string };
  assert.deepEqual(resumePlan({ launch, stored }), {
    kind: "call",
    action: "repair",
  });
  const held = {
    ...saved,
    round: { action: "reread" },
    reply: { session_id: "held-reread" },
  };
  const combined = (pending_turn: unknown) =>
    pendingWork({
      launch,
      stored: { ...stored, pending_turn, pending_reread: held },
    });
  assert.equal(combined(saved).turn?.round.action, "repair");
  assert.equal(combined(saved).reread?.reply.session_id, "held-reread");
  for (const mismatch of [
    { base: "old" },
    { issue_digest: "old" },
    { agreement_generation: -1 },
    { implemented: "other" },
    { reply: {} },
  ]) {
    const pending_turn = { ...saved, ...mismatch };
    const pending = combined(pending_turn);
    assert.equal(pending.turn, null);
    assert.equal(pending.reread?.reply.session_id, "held-reread");
    assert.equal(
      resumePlan({ launch, stored: { ...stored, pending_turn } }),
      null,
    );
  }
  const path = join(worktree, "result.test.ts");
  const original = readFileSync(path);
  writeFileSync(path, sampleTest("conflict"));
  rewriteLaunch(f, () => ({
    ...stored,
    pending_turn: { ...saved, agreement_generation: -1 },
  }));
  const conflict = await integrateCopy(
    preparedAt(worktree)!,
    saved.implemented,
    async () => "unresolved",
    () => null,
    "repair",
  );
  assert.equal(conflict?.reason, "test-conflict", conflict?.detail);
  rewriteLaunch(f, () => stored);
  writeFileSync(path, original);
  assert.deepEqual(observations(f).sort(), [...allSides, ...allSides].sort());
  assertSucceeded(resume());
  assert.deepEqual(observations(f).slice(6).sort(), allSides);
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
        resolve: [resolution(path, original, merged)],
      },
      false,
      ISSUE_REPLY.body,
      files,
    ),
  };
}
test("a crashing resolution can be replaced on resume", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0",()=>{});';
  const { start, resume, f, read } = setup({
    implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
    resolve: [
      resolution(
        path,
        original,
        merged + 'process.kill(process.pid,"SIGKILL");',
      ),
    ],
  });
  const first = assertStopped(start(), "verification-technical");
  assert.match(String(first.detail), /result.test.ts.*SIGKILL/);
  assert.equal(read(path), original);
  fakeRounds(f, {
    resolve: [resolution(path, original, merged)],
    ...CLEAN_REVIEWS,
  });
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

test("a resolved copy survives interruption before mapping without requesting another solution", () => {
  const { path, original, merged, start, resume, f, read } = conflictingTests({
    "z-interrupt.test.ts":
      sampleTest("interrupt") +
      `
      import {existsSync} from "node:fs";
      if (existsSync(".git/implementation.patch") && existsSync(process.env.LOGS + "/interrupt-measurement"))
        process.kill(process.pid, "SIGKILL");`,
  });
  const marker = join(f.logs, "interrupt-measurement");
  writeFileSync(marker, "");
  const failure = assertStopped(
    start({ LAUNCH_TEST_JOBS: "1" }),
    "verification-technical",
  );
  assert.match(String(failure.detail), /z-interrupt.test.ts.*SIGKILL/);
  assert.equal(read(path), original);
  unlinkSync(marker);
  fakeRounds(f, CLEAN_REVIEWS);
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  const mapping = assertStopped(resume(), "verification-failed");
  assert.match(String(mapping.detail), /Independent audit required/);
  assert.equal(read(path), original);
  const dir = dirname(launchPathOf(f));
  const file = join(
    dir,
    readdirSync(dir).find((name) => name.startsWith("resolution-"))!,
  );
  const saved = readFileSync(file, "utf8");
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(saved), tree: "changed" }),
  );
  const rejected = assertStopped(resume(), "verification-failed");
  assert.match(String(rejected.detail), /Cannot read joined tree/);
  assert.equal(read(path), original);
  writeFileSync(file, saved);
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

function interruptApply(f: Fixture, worktree: string) {
  interceptGit(
    f,
    `if [ "$1" = apply ] && [ "$3" = - ] && [ "$PWD" = '${worktree}' ]; then '${realGit}' "$@" && exit 1; fi`,
  );
}

const interruptedApply = replayFixture(() => {
  const { path, merged, start, f, worktree, read, resume } = conflictingTests();
  interruptApply(f, worktree);
  assertStopped(start(), "verification-failed");
  assert.equal(read(path), merged);
  assert.equal(launchRecord(worktree).integration, undefined);
  unlinkSync(join(f.bin, "git"));
  return { ...f, worktree, path, merged, read, resume };
});

test("interruption just after applying the resolution does not apply it twice", () => {
  const f = interruptedApply();
  const { path, merged, read, resume } = f;
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

test("resume rejects a changed archive and requires the applied checkpoint digest", () => {
  const f = interruptedApply();
  const { resume, worktree, path, merged, read } = f;
  const dir = gateLocation(worktree)!.dir;
  const file = join(
    dir,
    readdirSync(dir).find((name) => name.startsWith("applied-"))!,
  );
  const saved = JSON.parse(readFileSync(file, "utf8"));
  const archive = join(saved.dir, ".git", "integration.json");
  const original = readFileSync(archive, "utf8");
  writeFileSync(
    archive,
    JSON.stringify({ ...JSON.parse(original), evidence: "replaced" }),
  );
  const rejected = assertStopped(resume(), "verification-failed");
  assert.match(
    String(rejected.detail),
    /no longer matches the submitted implementation/,
  );
  writeFileSync(archive, original);
  writeFileSync(file, original);
  assertStopped(resume(), "verification-failed");
  writeFileSync(file, JSON.stringify(saved));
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
          self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
          independent: [
            ...CLEAN_REVIEWS.independent,
            ...CLEAN_REVIEWS.independent,
          ],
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
      const stored = launchRecord(worktree);
      const checks = stored.checks as { tree: string; outcome: string }[];
      const reviews = stored.reviews as { tree: string }[];
      assert.equal(reviews.length, 2);
      assert.notEqual(reviews[0].tree, reviews[1].tree);
      assert.deepEqual(
        reviews.map((r) => r.tree),
        checks.map((c) => c.tree),
      );
      assert.equal(git(worktree, "rev-parse", "HEAD^{tree}"), reviews[1].tree);
      assert.equal(git(worktree, "rev-parse", "HEAD^"), stored.base);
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
  assert.equal(copies, 1);
  assertNoReview(roles());
});

for (const interrupted of [false, true])
  test(
    "static failures are repaired before any comparison test runs, interrupted=" +
      interrupted,
    () => {
      const files = checkedPackage("exit 0");
      const manifest = JSON.parse(files["package.json"]);
      manifest.scripts["check:static"] =
        'echo static >> "$LOGS/order"; test -f fixed || { echo "CHANGE.md:1: error"; exit 1; }';
      const { f, start, read, resume, worktree } = setup(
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
      if (interrupted) {
        interruptApply(f, worktree);
        assertStopped(start(), "verification-failed");
        assert.equal(launchRecord(worktree).integration, undefined);
        assert.equal(readLog(f, "order"), "static\nstatic\n");
        unlinkSync(join(f.bin, "git"));
        assertSucceeded(resume());
      } else assertSucceeded(start());
      assert.equal(read("fixed"), "yes");
      assert.deepEqual(
        readFileSync(join(f.logs, "order"), "utf8").trim().split("\n"),
        [
          ...(interrupted ? ["static", "static"] : []),
          "static",
          "static",
          "static",
          "test",
        ],
      );
    },
  );

test("scheduler changes rerun both failing and successful files", () => {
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
  assert.deepEqual(observations(f), ["joined", "joined"]);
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
  assert.deepEqual(observations(f), ["joined"]);
});

test("an interrupted join reruns completed and interrupted files", () => {
  const { f, start, resume } = setup({}, false, ISSUE_REPLY.body, {
    ...observedFiles,
    "test-timings.json": JSON.stringify({
      version: 1,
      files: { "observe.test.ts": 100, "a.test.ts": 50 },
    }),
    "a.test.ts":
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
  assert.match(String(failure.detail), /a.test.ts.*SIGKILL/);
  assert.deepEqual(observations(f), ["joined"]);
  assertSucceeded(resume());
  assert.equal(readLog(f, "attempts"), "attempt\nattempt\n");
  assert.deepEqual(observations(f), ["joined", "joined"]);
});

for (const onlyJoined of [true, false])
  test(
    "unattributed static failure stops without repair, joined only=" +
      onlyJoined,
    () => {
      const files = checkedPackage("exit 0");
      const manifest = JSON.parse(files["package.json"]);
      manifest.scripts["check:static"] = onlyJoined
        ? "test ! -f result.test.ts"
        : "echo 'base.ts:3: error'; exit 1";
      const { start, roles } = setup({}, true, ISSUE_REPLY.body, {
        ...files,
        "package.json": JSON.stringify(manifest),
      });
      assertStopped(
        start(),
        onlyJoined ? "test-conflict" : "verification-technical",
      );
      assert.ok(!roles().includes("continue"));
      assertNoReview(roles());
    },
  );

for (const mode of ["selected", "missing target", "undeclared"]) {
  test(
    "Rein selection preserves changed tests and full isolated quality: " + mode,
    () => {
      const select = mode !== "undeclared";
      const local = mode !== "selected";
      const files = checkedPackage(
        select
          ? "bun run check:static && ./bin/rein affected"
          : "bun run check:static --incremental && bun run check:affected",
      );
      const manifest = JSON.parse(files["package.json"]);
      if (select) manifest.tack = { joinSelection: "rein" };
      if (local) manifest.scripts["check:development"] = "echo local-only";
      manifest.scripts["check:static"] = "echo static";
      manifest.scripts["check:affected"] = "./bin/rein affected";
      const f = fixture();
      mkdirSync(join(f.repo, "bin"));
      writeFileSync(join(f.repo, "bin/rein"), "", { mode: 0o755 });
      commitToBase(f, {
        ".gitignore": "node_modules/\n.rein/records/\n",
        ...files,
        "package.json": JSON.stringify(manifest),
        ".rein/config.json": JSON.stringify({
          runner: "bun",
          testGlobs: ["*.test.ts", "*_test.ts"],
          dependencies: [{ inputs: ["CHANGE.md"], tests: ["related.test.ts"] }],
          assurance: ["mode.test.ts"],
        }),
        "related.test.ts": sampleTest("related"),
        "mode.test.ts": sampleTest("mode"),
        "outside.test.ts": `import test from "node:test";
test("outside", () => {
  if (process.env.ISOLATED_CHECK === "1")
    require("node:fs").writeFileSync(process.env.LOGS + "/outside", process.cwd());
});`,
        ".hidden/outside.test.ts": sampleTest("outside glob"),
        "bin/rein": `#!/bin/sh\nexport ISOLATED_CHECK=$REIN_FULL\necho "full=$REIN_FULL"\nexec "${join(import.meta.dirname, "../../../../../rein/bin/rein")}" "$@"\n`,
      });
      fakeGh(f, ISSUE_REPLY);
      const { start, worktree } = verificationRun(prepareVerification(f), {
        implement: [
          { ...IMPLEMENTED, files: { "branch_test.ts": sampleTest("branch") } },
        ],
      });
      const chosen = [
        ".hidden/outside.test.ts",
        "branch_test.ts",
        "mode.test.ts",
        "related.test.ts",
        "result.test.ts",
      ];
      const all = [...chosen, "outside.test.ts"].sort();
      const incomplete = mode === "missing target";
      assertSucceeded(
        start(
          incomplete
            ? {
                TEST_SELECTION: JSON.stringify({
                  kind: "some",
                  tests: chosen.filter((path) => path !== "branch_test.ts"),
                }),
              }
            : {},
        ),
      );
      if (incomplete) {
        const input = JSON.parse(readLog(f, "selection-input"));
        assert.deepEqual(input.tests.sort(), all);
        assert.deepEqual(input.changed.sort(), [
          "CHANGE.md",
          "branch_test.ts",
          "result.test.ts",
        ]);
      }
      const rows = JSON.parse(readFileSync(runPathsOf(f).joined, "utf8"));
      assert.deepEqual(
        rows.map((row: { path: string }) => row.path).sort(),
        mode === "selected" ? chosen : all,
      );
      const record = launchRecord(worktree).checks as {
        development: { log_tail: string };
        log_tail: string;
      }[];
      assert.match(
        record[0].development.log_tail,
        local ? /local-only/ : /static/,
      );
      assert.equal(record[0].development.log_tail.includes("full="), !local);
      assert.doesNotMatch(record[0].log_tail, /local-only/);
      assert.match(record[0].log_tail, /full=1/);
      assert.notEqual(readLog(f, "outside"), worktree);
    },
  );
}
