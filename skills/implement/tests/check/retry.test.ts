import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  checkedPackage,
  assertStopped,
  assertSucceeded,
  fakeGh,
  IMPLEMENTED,
  ISSUE_REPLY,
  git,
  launchRecord,
  run,
  useLaunchFixture,
  replayFixture,
  rewriteLaunch,
  roundWorker,
} from "../fixtures/launcher.ts";
import { planCapture } from "../fixtures/capture.ts";
import {
  auditRequired,
  setup,
  stubBun,
} from "../verification/fixtures/setup.ts";
useLaunchFixture();

const buildTimeout = (output = "", seed = false) => {
  const rein = join(import.meta.dirname, "../../../../rein/bin/rein");
  const { f, start, worktree, roles, resume } = setup(
    {
      ...(output === "overflow" && {
        ...auditRequired,
        implement: [
          {
            ...IMPLEMENTED,
            files: {
              "large.ts": "export const text = '" + "x".repeat(50000) + "';",
            },
          },
        ],
      }),
      continue: [{ reply: { session_id: "s-1", result: "unchanged" } }],
    },
    true,
    ISSUE_REPLY.body,
    {
      ".gitignore": "node_modules\n/tsconfig.bun-check.tsbuildinfo\n",
      ...(output.startsWith("rein") && {
        ".gitignore": "node_modules\n.rein/records/\n",
        ".rein/config.json": JSON.stringify({
          runner: "bun",
          testGlobs: ["*.test.ts"],
        }),
        ...checkedPackage(`"${rein}" affected --base HEAD`),
        "implementation.test.ts":
          'import {test,expect} from "bun:test"; test("below",()=>{if(process.env.SLOW==="1"){require("node:fs").writeFileSync(process.env.LOGS+"/final-ready","ready"); Bun.sleepSync(20000);} expect(9).toBeLessThan(10)});',
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { noEmit: true },
        files: ["value.ts"],
      }),
    },
  );
  if (output === "overflow")
    roundWorker(f, {
      mapping:
        'if (stdin.length > 52000 || stdin.includes("x".repeat(50000))) process.exit(1);',
    });
  if (seed)
    roundWorker(f, {
      beforeTurn: `
if (role === "implement") {
  for (let i = 0; i < 2; i++) require("node:child_process").execFileSync(${JSON.stringify(rein)}, ["affected", "--base", "HEAD~1"], {
    cwd: ${JSON.stringify(worktree)}, env: { ...process.env, REIN_FULL: "1", REIN_BASE: undefined },
  });
}`,
    });
  stubBun(
    f,
    `if [ "$1" = run ] && [ "$2" = check:feedback ]; then
  [ "$REIN_FULL" = 1 ] && exec "$NODE" "$@"
  echo final >> "$LOGS/starts"
  result=$(cat "$LOGS/outcome")
  if [ "${output}" = rein ] || { [ "${output}" = rein-pass ] && [ "$result" = pass ]; }; then
    if [ "$result" = wait ]; then export SLOW=1; fi
    exec "$NODE" "$@"
  fi
  if [ "$result" = "${output}" ]; then
    "$NODE" check --no-script --incremental || exit 2
  fi
  if [ "${output}" = leftover ] && [ "$result" = wait ]; then echo mine > leftover.tmp; fi
  case "$result" in wait) echo ready > "$LOGS/final-ready"; exec sleep 10;; fail) exit 1;; esac
  exit 0
fi
if [ "$1" = test ]; then echo "$PWD $2" >> "$LOGS/starts"; fi`,
  );
  const outcome = (value: string) =>
    writeFileSync(join(f.logs, "outcome"), value);
  outcome("wait");
  const env = {
    TEST_FINAL_LIMIT:
      output.startsWith("rein") || output === "wait" || output === "pass"
        ? "2000"
        : "300",
  };
  assertStopped(
    start(env),
    output === "leftover" ? "tree-changed" : "check-failed",
  );
  assert.ok(existsSync(join(f.logs, "final-ready")), "final check started");
  const retry = (extra = {}) =>
    run(f, ["resume", worktree, "--recover", "continue"], { ...env, ...extra });
  const starts = () =>
    readFileSync(join(f.logs, "starts"), "utf8").trim().split("\n");
  return { ...f, f, worktree, roles, resume, retry, starts, outcome };
};

const timeout = replayFixture(buildTimeout);

test("only explicit recovery reruns integration before each final check", () => {
  const { worktree, roles, retry, starts, outcome, resume } = timeout();
  const head = git(worktree, "rev-parse", "HEAD");
  const before = starts();
  assertStopped(resume(), "check-failed");
  assertStopped(retry(), "check-failed");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  outcome("pass");
  assertSucceeded(retry());
  const attempts = starts().slice(before.length);
  assert.equal(attempts.filter((stage) => stage === "final").length, 2);
  assert.ok(attempts.indexOf("final") > 0);
  assert.ok(attempts.lastIndexOf("final") > attempts.indexOf("final") + 1);
  assert.ok(!roles().includes("continue"));
  assert.equal(
    git(worktree, "rev-parse", "HEAD^{tree}"),
    (launchRecord(worktree).integration as { tree: string }).tree,
  );
});

test("an explicit retry applies the same review order guard as resume without starting another reviewer", () => {
  const { f, worktree, retry, resume, outcome, roles, starts } = timeout();
  const head = git(worktree, "rev-parse", "HEAD");
  const reviewers = () =>
    roles().filter((role) => role === "independent" || role === "self");
  const before = reviewers();
  const finals = () => starts().filter((stage) => stage === "final");
  const attempts = finals();
  rewriteLaunch(f, (stored) => ({
    ...stored,
    reviews: [
      ...(stored.reviews as unknown[]),
      ...(stored.reviews as unknown[]),
    ],
  }));
  outcome("pass");
  assertStopped(resume(), "review-inconsistent");
  assertStopped(retry(), "review-inconsistent");
  assert.deepEqual(reviewers(), before);
  assert.deepEqual(finals(), attempts);
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
});

test("a timeout retry cannot commit after capture becomes required", () => {
  const { f, worktree, retry, outcome, starts } = timeout();
  const head = git(worktree, "rev-parse", "HEAD");
  const attempts = starts().filter((stage) => stage === "final");
  planCapture(f);
  outcome("pass");
  assertStopped(retry(), "not-captured");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.deepEqual(
    starts().filter((stage) => stage === "final"),
    attempts,
  );
});

test("a new test failure stops before commit and needs a repair", () => {
  const { worktree, retry, outcome, roles, resume } = timeout();
  const head = git(worktree, "rev-parse", "HEAD");
  outcome("fail");
  assertStopped(retry(), "check-failed");
  assertStopped(resume(), "check-failed");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.ok(!roles().includes("continue"));
  outcome("pass");
  assertSucceeded(retry());
  assert.ok(roles().includes("continue"));
});

test("untracked edits after timeout remain untouched at the same HEAD", () => {
  const { worktree, retry, outcome, roles } = timeout();
  const head = git(worktree, "rev-parse", "HEAD");
  outcome("pass");
  const path = join(worktree, "external");
  writeFileSync(path, "mine");
  assertStopped(retry(), "tree-changed");
  assert.equal(readFileSync(path, "utf8"), "mine");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  assert.ok(!roles().includes("continue"));
});

test("regenerate a missing case index from submitted work without copying a large product patch into the prompt", () => {
  const { worktree, retry, outcome, roles } = timeout("overflow");
  const index = () =>
    join(
      (launchRecord(worktree).integration as { dir: string }).dir,
      ".git",
      "case-index.json",
    );
  const original = index();
  unlinkSync(original);
  outcome("pass");
  assertSucceeded(retry());
  assert.notEqual(index(), original);
  assert.ok(JSON.parse(readFileSync(index(), "utf8")).length);
  assert.ok(!roles().includes("continue"));
});

for (const change of ["broken integration", "environment", "dependency"]) {
  test("repeat integration after " + change, () => {
    const { worktree, retry, outcome, roles, starts } = timeout();
    const before = starts().length;
    const dir = (launchRecord(worktree).integration as { dir: string }).dir;
    if (change === "dependency") {
      const modules = join(worktree, "node_modules");
      mkdirSync(modules, { recursive: true });
      writeFileSync(join(modules, "extra.js"), "changed");
    }
    if (change === "broken integration")
      writeFileSync(join(dir, ".git", "integration.json"), "{broken");
    outcome("pass");
    assertSucceeded(
      retry(change === "environment" ? { NODE_ENV: "changed" } : {}),
    );
    assert.ok(!roles().includes("continue"));
    assert.ok(starts().length > before + 1);
    assert.notEqual(
      (launchRecord(worktree).integration as { dir: string }).dir,
      dir,
    );
  });
}

test("returning to the same agreement after drift cannot resume the timed out check", () => {
  const { f, worktree, retry, outcome, starts } = timeout();
  const before = starts();
  fakeGh(f, { ...ISSUE_REPLY, title: "B" });
  assertStopped(retry(), "requirements-changed");
  fakeGh(f, ISSUE_REPLY);
  outcome("pass");
  assertStopped(retry(), "verification-failed");
  assert.equal(launchRecord(worktree).agreement_generation, 1);
  assert.deepEqual(starts(), before);
});

test("a timeout with leftover edits requires restoration and fresh integration", () => {
  const { worktree, roles, retry, starts, outcome } = timeout("leftover");
  const path = join(worktree, "leftover.tmp");
  const before = starts();
  outcome("pass");
  assertStopped(retry(), "tree-changed");
  assert.equal(readFileSync(path, "utf8"), "mine\n");
  assert.deepEqual(starts(), before);
  unlinkSync(path);
  assertSucceeded(retry());
  assert.ok(!roles().includes("continue"));
  assert.ok(starts().length > before.length + 1);
  assert.equal(starts().filter((stage) => stage === "final").length, 2);
});

for (const stage of ["wait", "pass"]) {
  test(
    "incremental Bun output during " + stage + " allows fresh integration",
    () => {
      const { worktree, roles, retry, starts, outcome } = timeout(stage);
      const before = starts();
      outcome("pass");
      assertSucceeded(retry());
      assert.equal(
        readFileSync(join(worktree, "tsconfig.bun-check.tsbuildinfo"))
          .subarray(0, 10)
          .toString(),
        "bun check\0",
      );
      assert.ok(starts().length > before.length + 1);
      assert.ok(!roles().includes("continue"));
      assert.equal(
        git(worktree, "rev-parse", "HEAD^{tree}"),
        (launchRecord(worktree).integration as { tree: string }).tree,
      );
    },
  );
}

for (const mode of ["rein", "rein-pass", "stopped"]) {
  test("pinned rein affected after timeout: " + mode, () => {
    const changed = mode === "stopped";
    const { worktree, retry, outcome, roles, starts } = timeout(
      changed ? "rein-pass" : mode,
      false,
    );
    const path = join(worktree, ".rein/records", "records.json");
    const last = (
      launchRecord(worktree).checks as {
        timed_out?: boolean;
        log_tail: string;
      }[]
    ).at(-1)!;
    assert.equal(last.timed_out, true);
    if (mode === "rein") assert.match(last.log_tail, /implementation.test.ts/);
    if (mode === "rein" && existsSync(path))
      assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
        version: 4,
        tests: {},
      });
    else assert.equal(existsSync(path), false);
    const before = starts();
    const dir = (launchRecord(worktree).integration as { dir: string }).dir;
    if (changed) {
      mkdirSync(join(worktree, ".rein/records"), { recursive: true });
      writeFileSync(
        path,
        JSON.stringify({ version: 4, tests: {} }, null, 2) + "\n",
      );
    }
    outcome("pass");
    assertSucceeded(retry());
    assert.ok(
      JSON.parse(readFileSync(path, "utf8")).tests["implementation.test.ts"],
    );
    assert.equal(
      JSON.parse(
        readFileSync(join(worktree, ".rein/records/verified.json"), "utf8"),
      ).version,
      1,
    );
    assert.ok(!roles().includes("continue"));
    assert.notEqual(
      (launchRecord(worktree).integration as { dir: string }).dir,
      dir,
    );
    assert.ok(starts().length > before.length + 1);
    assert.equal(
      git(worktree, "rev-parse", "HEAD^{tree}"),
      (launchRecord(worktree).integration as { tree: string }).tree,
    );
  });
}

for (const seed of [false, true]) {
  test(
    "fresh integration preserves Rein publication after " +
      (seed ? "a previous publication" : "two timeouts"),
    () => {
      const { worktree, retry, outcome, roles, starts } = timeout("rein", seed);
      const integration = () =>
        (launchRecord(worktree).integration as { dir: string }).dir;
      const dir = integration();
      const state = () => {
        const db = new DatabaseSync(
          join(worktree, ".rein/records/writers.sqlite"),
          { readOnly: true },
        );
        try {
          return Object.values(
            db.prepare("SELECT issued, published FROM verification").get()!,
          );
        } finally {
          db.close();
        }
      };
      const before = starts();
      if (!seed) assertStopped(retry(), "check-failed");
      assert.deepEqual(state(), seed ? [3, 2] : [2, 0]);
      outcome("pass");
      assertSucceeded(retry());
      assert.deepEqual(state(), seed ? [4, 4] : [3, 3]);
      assert.notEqual(integration(), dir);
      assert.ok(!roles().includes("continue"));
      assert.equal(
        starts()
          .slice(before.length)
          .filter((stage) => stage === "final").length,
        seed ? 1 : 2,
      );
    },
  );
}
