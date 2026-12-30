import * as conflict from "../fixtures/conflict.ts";
import { gateLocation } from "../../../../_lib/gate.ts";
import { integrateCopy } from "../../../scripts/verification/join.ts";
import { passedIntegration } from "../../../scripts/verification/independent.ts";
import {
  matchingIntegration,
  pendingWork,
  preparedAt,
} from "../../../scripts/launch/state.ts";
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
  roundWorker,
  commitToBase,
  fixture,
  fakeGh,
  prepareVerification,
  replayFixture,
  rewriteLaunch,
  run,
  worktreeOf,
  callCount,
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
  assertNoReview,
} from "../../fixtures/launcher.ts";
import { readLog } from "../fixtures/workers.ts";
import { verified } from "../fixtures/replies.ts";
import {
  twoReviews,
  verificationRun,
  setup,
  reducedAssertions,
  auditRequired,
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
    {
      ...auditRequired,
      implement: [{ ...IMPLEMENTED, files: changedObserver }],
    },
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
      verify: [
        { files: { ...sameTree.files, ...reducedAssertions }, reply: verified },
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

for (const mode of ["duplicate", "unique", "unsubstantiated"]) {
  test("repair removes a previous implementation test: " + mode, () => {
    const { start, f, worktree } = setup({
      implement: [
        {
          ...IMPLEMENTED,
          files: {
            "value.ts": limitSource,
            "extra.test.ts":
              mode === "unique"
                ? 'import {test,expect} from "bun:test"; import {allowed} from "./value"; test("limit",()=>expect(allowed(10)).toBe(true));'
                : boundary,
          },
        },
      ],
      verify: [{ files: { "result.test.ts": boundary }, reply: verified }],
      self: [
        REJECTED.self as Turn,
        { reply: judging("self-2", allStates("fixed")) },
      ],
      independent: [
        REJECTED.independent as Turn,
        { reply: judging("ind-2", allStates("fixed")) },
      ],
      repair: [REPAIRED],
    });
    roundWorker(f, {
      beforeChange: 'if(role==="repair")fs.unlinkSync("extra.test.ts");',
      mapping: `
        const removed=data.changes.find(c=>c.kind==="removed");
        const original=data.changes.find(c=>c.from==="previous"&&c.path==="extra.test.ts");
        if(removed?.name!=="limit" || !original || !fs.readFileSync(original.originalFile,"utf8").includes("toBe"))process.exit(1);
      `,
      reductionVerdict: mode === "unique" ? "weakened" : undefined,
      replacement: mode === "duplicate" ? "result.test.ts" : undefined,
    });
    const result = start();
    if (mode !== "duplicate") {
      assertStopped(
        result,
        mode === "unique" ? "verification-conflict" : "verification-technical",
      );
      assert.equal((launchRecord(worktree).reviews as unknown[]).length, 1);
      return;
    }
    assertSucceeded(result);
    assert.equal(
      readFileSync(join(worktree, "result.test.ts"), "utf8"),
      boundary,
    );
    assert.equal(git(worktree, "ls-files", "extra.test.ts"), "");

    const stored = launchRecord(worktree);
    const receipt = stored.integration as {
      dir: string;
      session: string;
      tree: string;
      changes: { id: number; caseIds?: number[] }[];
    };
    const input = JSON.parse(readLog(f, "mapping-input"));
    const removed = input.changes.findIndex(
      (c: { kind?: string }) => c.kind === "removed",
    );
    const answer = receipt.changes.find((c) => c.id === removed);
    assert.ok(answer);
    const replay = () =>
      passedIntegration(stored, receipt.session, receipt.tree);
    assert.equal(replay(), true);
    for (const ids of [[], [999], [0, 0]]) {
      answer.caseIds = ids;
      writeFileSync(
        join(receipt.dir, ".git", "integration.json"),
        JSON.stringify(receipt),
      );
      assert.ok(matchingIntegration(stored, receipt.session));
      assert.equal(
        replay(),
        false,
        "invalid replacement " + JSON.stringify(ids),
      );
    }
  });
}

test("repair without edits repeats mapping and both reviews", () => {
  const { start, f, roles } = repairRun({ reply: REPAIRED.reply });
  assertSucceeded(start());
  assert.equal(
    stageTimingOf(dirname(launchPathOf(f))).stage_timing.history.filter(
      (row) => row.stage === "mapping" && row.status === "passed",
    ).length,
    2,
  );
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

test("a crashing resolution can be replaced on resume", () => {
  const { start, resume, f, read } = conflict.setup(
    conflict.merged + 'process.kill(process.pid,"SIGKILL");',
  );
  const first = assertStopped(start(), "verification-technical");
  assert.match(String(first.detail), /result.test.ts.*SIGKILL/);
  assert.equal(read(conflict.path), conflict.original);
  fakeRounds(f, conflict.resolved);
  assertSucceeded(resume());
  assert.equal(read(conflict.path), conflict.merged);
  assert.equal(callCount(f, "resolve"), 2);
});

test("a resolved copy survives interruption before mapping without requesting another solution", () => {
  const { start, resume, f, read } = conflict.setup(conflict.merged, {
    "z-interrupt.test.ts":
      sampleTest("interrupt") +
      `
      import {existsSync} from "node:fs";
      if (existsSync("CHANGE.md") && require("node:fs").readFileSync("result.test.ts","utf8").includes("verify 0") && existsSync(process.env.LOGS + "/interrupt-measurement"))
        process.kill(process.pid, "SIGKILL");`,
  });
  const marker = join(f.logs, "interrupt-measurement");
  writeFileSync(marker, "");
  const failure = assertStopped(
    start({ LAUNCH_TEST_JOBS: "1" }),
    "verification-technical",
  );
  assert.match(String(failure.detail), /z-interrupt.test.ts.*SIGKILL/);
  assert.equal(read(conflict.path), conflict.original);
  unlinkSync(marker);
  fakeRounds(f, CLEAN_REVIEWS);
  writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  const mapping = assertStopped(resume(), "verification-failed");
  assert.match(String(mapping.detail), /Independent audit required/);
  assert.equal(read(conflict.path), conflict.original);
  const file = checkpoint(f, "resolution");
  const saved = readFileSync(file, "utf8");
  writeFileSync(
    file,
    JSON.stringify({ ...JSON.parse(saved), tree: "changed" }),
  );
  const rejected = assertStopped(resume(), "verification-failed");
  assert.match(String(rejected.detail), /Cannot read joined tree/);
  assert.equal(read(conflict.path), conflict.original);
  writeFileSync(file, saved);
  assertSucceeded(resume());
  assert.equal(read(conflict.path), conflict.merged);
  assert.equal(callCount(f, "resolve"), 1);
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
  const { start, resume, worktree, roles } = setup(twoReviews);
  assertSucceeded(start());
  const previous = launchRecord(worktree).integration;
  writeFileSync(join(worktree, "CHANGE.md"), "replacement\n");
  git(worktree, "commit", "--amend", "-am", "replacement");
  const result = assertSucceeded(resume());
  assert.equal((result.steps as { action: string }[])[0].action, "integrate");
  assert.notDeepEqual(launchRecord(worktree).integration, previous);
  assert.equal(roles().filter((r) => r === "implement").length, 1);
});

function checkpoint(f: Fixture, kind: "resolution" | "applied") {
  const dir = dirname(launchPathOf(f));
  const matches = readdirSync(dir).filter((name) =>
    name.startsWith(kind + "-"),
  );
  assert.equal(matches.length, 1, kind);
  return join(dir, matches[0]);
}

function interruptApply(f: Fixture, worktree: string) {
  interceptGit(
    f,
    `if [ "$1" = apply ] && [ "$3" = - ] && [ "$PWD" = '${worktree}' ]; then '${realGit}' "$@" && exit 1; fi`,
  );
}

const interruptedApply = replayFixture(() => {
  const { start, f, worktree, read, resume } = conflict.setup();
  interruptApply(f, worktree);
  assertStopped(start(), "verification-failed");
  assert.equal(read(conflict.path), conflict.merged);
  assert.equal(launchRecord(worktree).integration, undefined);
  unlinkSync(join(f.bin, "git"));
  return { ...f, read, resume };
});

test("interruption just after applying the resolution does not apply it twice", () => {
  const f = interruptedApply();
  const { read, resume } = f;
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(read(conflict.path), conflict.merged);
  assert.equal(callCount(f, "resolve"), 1);
});

test("resume rejects a changed archive and requires the applied checkpoint digest", () => {
  const f = interruptedApply();
  const { resume, read } = f;
  const file = checkpoint(f, "applied");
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
  assert.equal(read(conflict.path), conflict.merged);
  assert.equal(callCount(f, "resolve"), 1);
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
          ...twoReviews,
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
  const { start, read } = conflict.setup(conflict.merged, {
    "package.json": JSON.stringify({
      scripts: {
        format: "bun fmt --no-script .",
        "format:check": "bun run format --check",
      },
    }),
  });
  assertSucceeded(start());
  assert.equal(
    read(conflict.path),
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
        'echo static >> "$LOGS/order"; test ! -f CHANGE.md || test -f fixed || { echo CHANGE.md; echo "$PWD"; exit 1; }';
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
        assert.equal(readLog(f, "order"), "static\nstatic\nstatic\n");
        unlinkSync(join(f.bin, "git"));
        assertSucceeded(resume());
      } else assertSucceeded(start());
      assert.equal(read("fixed"), "yes");
      assert.deepEqual(
        readFileSync(join(f.logs, "order"), "utf8").trim().split("\n"),
        [
          ...(interrupted ? ["static", "static", "static"] : []),
          "static",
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
            ...reducedAssertions,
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
    {
      ...observedFiles,
      "value.ts": "export const limit = 9;",
    },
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
    if(existsSync("CHANGE.md") && existsSync("result.test.ts")) {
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

for (const [name, command] of [
  ["joined only", "test ! -f result.test.ts"],
  ["pre-existing", "echo 'base.ts:3: error'; exit 1"],
  [
    "different causes",
    "if test -f CHANGE.md; then echo CHANGE.md; else echo base.ts; fi; exit 1",
  ],
]) {
  test("static failure reports without repair: " + name, () => {
    const files = checkedPackage("exit 0");
    const manifest = JSON.parse(files["package.json"]);
    manifest.scripts["check:static"] = command;
    files["package.json"] = JSON.stringify(manifest);
    const { start, roles } = setup({}, true, ISSUE_REPLY.body, files);
    const joinedOnly = name === "joined only";
    const result = assertStopped(
      start(),
      joinedOnly ? "test-conflict" : "verification-technical",
      "report",
    );
    if (!joinedOnly) assert.match(String(result.detail), /base\.ts/);
    assert.ok(!roles().includes("continue"));
    assertNoReview(roles());
  });
}

test("a second static failure stops after one repair", () => {
  const files = checkedPackage("exit 0");
  const manifest = JSON.parse(files["package.json"]);
  manifest.scripts["check:static"] =
    "if test -f CHANGE.md; then test -f fixed && echo typecheck || echo format; exit 1; fi";
  files["package.json"] = JSON.stringify(manifest);
  const { start, roles } = setup(
    { continue: [{ ...IMPLEMENTED, files: { fixed: "yes" } }] },
    true,
    ISSUE_REPLY.body,
    files,
  );
  assertStopped(start(), "check-failed", "ask");
  assert.equal(roles().filter((role) => role === "continue").length, 1);
  assertNoReview(roles());
});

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
      const { files: rows } = launchRecord(worktree).integration as {
        files: { path: string }[];
      };
      assert.deepEqual(
        rows.map((row) => row.path).sort(),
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
