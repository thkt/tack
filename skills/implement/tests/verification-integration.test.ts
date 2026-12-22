/// <reference types="node" />
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  reject,
  scenario,
  limitEvidence,
  assessments,
  setup,
  verified,
  finding,
  comparison,
  boundary,
  limitSource,
} from "./_verification.ts";
import {
  checkedPackage,
  REJECTED,
  REPAIRED,
  judging,
  allStates,
  type Turn,
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeRounds,
  git,
  IMPLEMENTED,
  interceptGit,
  launchRecord,
  replay,
  useLaunchFixture,
  writeCommand,
} from "./_launch-fixture.ts";
import { judged } from "./_judgment.ts";

useLaunchFixture();

const joinedLimit = (complete: boolean) => {
  const path = "limit.test.ts";
  const testSource =
    boundary.replace(
      'test("limit"',
      'const check = globalThis.process.env.HIDE ? test.skip : test; check("limit"',
    ) + 'if (process.env.DUPLICATE) test("limit",()=>{});';
  const arranged = setup(
    {
      verify: [
        { files: { [path]: "wrong" }, reply: verified },
        {
          files: { [path]: testSource },
          reply: {
            session_id: "v2",
            result: JSON.stringify({
              expected: "limit is ten",
              findings: [],
              correctedCases: { [path]: ["limit"] },
            }),
          },
        },
      ],
      compare: [
        comparison("c", finding("test", "limit", [path])),
        {
          reply: {
            session_id: "c2",
            result: JSON.stringify({
              reason: "new API",
              outsideEvidence: limitEvidence(path),
              assessments: assessments(),
              expectedFailures: {
                [path]: "value.ts lacks the agreed limit export",
              },
              findings: [],
            }),
          },
        },
      ],
      implement: [
        {
          ...IMPLEMENTED,
          files: {
            "value.ts": complete
              ? limitSource
              : "export const allowed = () => true;",
            "package.json": checkedPackage("bun test ./implementation.test.ts")[
              "package.json"
            ],
          },
        },
      ],
    },
    true,
    "## 範囲\n\n- Add a named export limit to value.ts with numeric value 10.",
  );
  assertStopped(arranged.start(), "verification-technical");
  return arranged;
};
const completeLimit = replay(() => joinedLimit(true));

for (const mode of ["pass", "skip", "missing", "load", "duplicate"]) {
  test(
    "joined copy requires the formerly unloaded limit case once: " + mode,
    () => {
      const { resume, worktree, roles, f } =
        mode === "load" ? joinedLimit(false) : completeLimit();
      const bun = join(f.bin, "bun");
      if (mode !== "pass" && mode !== "load") {
        const action =
          mode === "skip"
            ? "export HIDE=1"
            : mode === "missing"
              ? 'set -- test ./implementation.test.ts "$3" "$4"'
              : "export DUPLICATE=1";
        writeCommand(
          bun,
          readFileSync(bun, "utf8").replace(
            "exec ",
            'if [ -f .git/implementation.patch ] && [ "$2" = ./limit.test.ts ]; then ' +
              action +
              "; fi\nexec ",
          ),
        );
      }
      const result = resume();
      if (mode === "pass") {
        assertSucceeded(result);
        const record = launchRecord(worktree);
        assert.equal(
          (record.integration as { tree: string }).tree,
          git(worktree, "rev-parse", "HEAD^{tree}"),
        );
        assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
      } else {
        assert.notEqual(result.status, 0);
        assert.ok(
          !roles().includes("self") && !roles().includes("independent"),
        );
      }
    },
  );
}

test("resume resolves competing edits in a copy and preserves both inputs exactly once", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0", () => {});\n';
  const { start, resume, f, roles, worktree, read } = setup({
    implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
  });
  const failure = assertStopped(start(), "test-conflict");
  const archive = join(String(failure.detail).split(": ")[0], ".git");
  assert.match(
    readFileSync(join(archive, "implementation.patch"), "utf8"),
    /branch/,
  );
  assert.match(
    readFileSync(join(archive, "independent.patch"), "utf8"),
    /verify 0/,
  );
  assert.equal(read(path), original);
  fakeRounds(f, { resolve: [{ files: { [path]: merged } }], ...CLEAN_REVIEWS });
  assertSucceeded(resume());
  assert.equal(read(path), merged);
  const record = launchRecord(worktree).integration as {
    files: { cases: { name: string }[] }[];
  };
  assert.deepEqual(record.files[0].cases.map((c) => c.name).sort(), [
    "branch",
    "verify 0",
  ]);
  assert.equal(roles().filter((r) => r === "implement").length, 1);
});

test("shared setup can disable implementation checks while the project command succeeds", async () => {
  const { start, worktree } = judged(
    {
      verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
      implement: [
        {
          ...IMPLEMENTED,
          files: {
            "value.ts": limitSource,
            "setup.ts":
              'import {test} from "bun:test"; export const check = test.skip;',
            "branch.test.ts":
              'import { check } from "./setup"; check("branch",()=>{});',
          },
        },
      ],
    },
    true,
  );
  assertStopped(await start(), "verification-technical");
  assert.equal(
    spawnSync(process.execPath, ["test"], { cwd: worktree }).status,
    0,
  );
});

test("a joined assertion returns to implementation even without a project check command", () => {
  const { start, roles, worktree, read } = setup({
    verify: [{ files: { "limit.test.ts": boundary }, reply: verified }],
    implement: [
      { ...IMPLEMENTED, files: { "value.ts": "export const limit = 9;" } },
    ],
    continue: [{ ...IMPLEMENTED, files: { "value.ts": limitSource } }],
  });
  assertSucceeded(start());
  assert.equal(read("limit.test.ts"), boundary);
  const calls = roles().slice(0, 4);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assert.equal(calls.at(-1), "continue");
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "compare", "continue"],
  );
  assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  assert.equal(launchRecord(worktree).checks, undefined);
});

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

test("repair resumes its pending integration before the next review", () => {
  const { start, resume, f, roles, worktree } = setup({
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
  writeFileSync(join(f.logs, "interrupt-mapping"), "repair");
  assertStopped(start(), "verification-failed");
  assert.ok(launchRecord(worktree).pending_turn);
  assertSucceeded(resume());
  assert.equal(roles().filter((r) => r === "repair").length, 1);
  assert.equal((launchRecord(worktree).repairs as unknown[]).length, 1);
  assert.equal(launchRecord(worktree).pending_turn, undefined);
});

test("a resolved copy survives interruption before mapping without requesting another solution", () => {
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0",()=>{});';
  const { start, resume, f, read } = setup({
    implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
    resolve: [{ files: { [path]: merged } }],
  });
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
  assert.ok(!roles().includes("independent"));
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
  const path = "result.test.ts";
  const original = sampleTest("branch");
  const merged = original + 'test("verify 0",()=>{});';
  const { start, resume, f, worktree, read } = setup({
    implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
    resolve: [{ files: { [path]: merged } }],
  });
  const real = spawnSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).stdout.trim();
  interceptGit(
    f,
    `if [ "$1" = apply ] && [ "$3" = - ] && [ "$PWD" = '${worktree}' ]; then '${real}' "$@" && exit 1; fi`,
  );
  assertStopped(start(), "verification-failed");
  assert.equal(read(path), merged);
  assert.equal(launchRecord(worktree).integration, undefined);
  interceptGit(f, "");
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(resume());
  assert.equal(read(path), merged);
});

for (const mode of ["partial target", "partial conflict returns"])
  test("launch follows the joined assertion result: " + mode, () => {
    const { args, partial, repair, skipped } = scenario(mode, "expect");
    const { start, resume, roles } = setup(...args);
    let result = start();
    if (partial) {
      assertStopped(result, "verification-technical");
      result = resume();
    }
    if (skipped) reject(assertStopped(result, "verification-technical"));
    else assertSucceeded(result);
    assert.equal(roles().includes("self"), !skipped);
    assert.equal(
      roles().filter((role) => role === "continue").length,
      repair ? 1 : 0,
    );
  });
