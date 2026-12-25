/// <reference types="node" />
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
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
  roundWorker,
} from "./_launch-fixture.ts";
import { setup, stubBun } from "./_verification.ts";
import { preparedAt } from "../scripts/launch-state.ts";
import { retrySnapshot, stableRecords } from "../scripts/retry.ts";

useLaunchFixture();

const buildTimeout = (output = "", seed = false) => {
  const rein = join(import.meta.dirname, "../../../rein/bin/rein");
  const { f, start, worktree, roles, resume } = setup(
    {
      ...(output === "overflow" && {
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
        ".gitignore": "node_modules\n.rein-records/\n",
        ".rein.json": JSON.stringify({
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
  case "$PWD" in */tack-verify-*/repo) exec "$NODE" "$@";; esac
  echo final >> "$LOGS/starts"
  result=$(cat "$LOGS/outcome")
  if [ "$result" = rein-writer ]; then
    "$NODE" "$@" || exit 1
    exec "$NODE" -e 'new (require("node:sqlite").DatabaseSync)(".rein-records/writers.sqlite").exec("INSERT INTO verification VALUES (2, 1, 1)")'
  fi
  if [ "$result" = rein-extra ]; then
    mkdir -p .rein-records
    echo mine > .rein-records/unrelated
    exec "$NODE" "$@"
  fi
  if [ "${output}" = rein ] || { [ "${output}" = rein-pass ] && [ "$result" = pass ]; }; then
    if [ "$result" = wait ]; then export SLOW=1; fi
    exec "$NODE" "$@"
  fi
  if [ "$result" = "${output}" ]; then
    "$NODE" check --no-script --incremental || exit 2
  fi
  if [ "${output}" = "records-$result" ] || [ "$result" = records-pass ] || [ "$result" = unlogged ]; then
    mkdir -p .rein-records
    echo '*' > .rein-records/.gitignore
    records='{}'
    if [ "$result" = unlogged ]; then records='${JSON.stringify({ version: 4, tests: {} }, null, 2)}'; fi
    echo "$records" > .rein-records/records.json
  fi
  if [ "${output}" = leftover ] && [ "$result" = wait ]; then echo mine > leftover.tmp; fi
  if [ "$result" = invalid ]; then
    printf 'bun check\\000truncated' > tsconfig.bun-check.tsbuildinfo
  fi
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

test("only explicit recovery repeats the final check on unchanged integration", () => {
  const { worktree, roles, retry, starts, outcome, resume } = timeout();
  const head = git(worktree, "rev-parse", "HEAD");
  const before = starts();
  assertStopped(resume(), "check-failed");
  assertStopped(retry(), "check-failed");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  outcome("pass");
  assertSucceeded(retry());
  assert.deepEqual(starts(), [...before, "final", "final"]);
  assert.ok(!roles().includes("continue"));
  assert.equal(
    git(worktree, "rev-parse", "HEAD^{tree}"),
    (launchRecord(worktree).integration as { tree: string }).tree,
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

for (const state of ["unchanged", "changed", "missing"]) {
  test("final retry with " + state + " mapping-input.json", () => {
    const { worktree, retry, outcome, roles, starts } = timeout("overflow");
    const before = starts();
    const receipt = () =>
      launchRecord(worktree).integration as { dir: string; overflow: string };
    const { dir, overflow } = receipt();
    assert.equal(overflow, join(dir, ".git", "mapping-input.json"));
    assert.ok(
      JSON.parse(readFileSync(overflow, "utf8")).implementation.length > 48000,
    );
    if (state === "changed") writeFileSync(overflow, "{}");
    if (state === "missing") unlinkSync(overflow);
    outcome("pass");
    assertSucceeded(retry());
    if (state === "unchanged") {
      assert.deepEqual(starts(), [...before, "final"]);
      assert.equal(receipt().dir, dir);
      assert.ok(!roles().includes("continue"));
    } else {
      assert.notEqual(receipt().dir, dir);
      assert.ok(starts().length > before.length + 1);
      assert.ok(roles().includes("continue"));
    }
  });
}

function retryEvidence() {
  const { worktree, logs } = timeout();
  const prepared = preparedAt(worktree)!;
  const { tree, dir } = prepared.stored.integration as {
    tree: string;
    dir: string;
  };
  return { worktree, logs, dir, read: () => retrySnapshot(prepared, tree) };
}

test("retry binds local link targets and rejects links outside the worktree", () => {
  const { worktree, logs, read } = retryEvidence();
  const link = join(worktree, "link");
  const snapshot = (target: string) => {
    symlinkSync(target, link);
    const value = read();
    unlinkSync(link);
    return value;
  };
  const first = snapshot("value.ts");
  const second = snapshot("package.json");
  assert.ok(first && second);
  assert.notEqual(first.digest, second.digest);
  assert.equal(snapshot(logs), null);
});

test("final retry binds both baselines and the integration records", () => {
  const { dir, read: snapshot } = retryEvidence();
  const original = join(dir, ".git", "original.json");
  const { independentDir, branchDir } = JSON.parse(
    readFileSync(original, "utf8"),
  );
  const before = snapshot();
  assert.ok(before);
  assert.equal(snapshot()?.digest, before.digest);
  for (const path of [
    join(independentDir, ".git", "runs.json"),
    join(branchDir, ".git", "runs.json"),
    join(dir, ".git", "integration.json"),
    original,
  ]) {
    const data = readFileSync(path, "utf8");
    writeFileSync(path, data + " ");
    const changed = snapshot();
    assert.ok(changed, path);
    assert.notEqual(changed.digest, before.digest, path);
    unlinkSync(path);
    assert.equal(snapshot(), null, path);
    writeFileSync(path, data);
  }
  writeFileSync(original, "{broken");
  assert.equal(snapshot(), null);
});

for (const [change, name] of [
  ["changed", "mapping.json"],
  ["missing", "mapping.json"],
  ["changed", "original.json"],
  ["changed", "integration.json"],
  ["dependency"],
  ["environment"],
] as const) {
  test("repeat integration after " + [change, name].join(" ").trim(), () => {
    const { worktree, retry, outcome, roles, starts } = timeout();
    const before = starts().length;
    const dir = (launchRecord(worktree).integration as { dir: string }).dir;
    if (change === "dependency") {
      mkdirSync(join(worktree, "node_modules"), { recursive: true });
      writeFileSync(join(worktree, "node_modules/extra.js"), "changed");
    } else if (name) {
      const path = join(dir, ".git", name);
      if (change === "missing") unlinkSync(path);
      else writeFileSync(path, "{broken");
    }
    outcome("pass");
    assertSucceeded(
      retry(change === "environment" ? { NODE_ENV: "changed" } : {}),
    );
    assert.ok(roles().includes("continue"));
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
  assert.deepEqual(
    roles().filter((role) => role === "continue"),
    ["continue"],
  );
  assert.ok(starts().length > before.length + 1);
  assert.equal(starts().filter((stage) => stage === "final").length, 2);
});

for (const stage of ["wait", "pass"]) {
  test(
    "incremental Bun output during " +
      stage +
      " preserves the final-only retry",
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
      assert.deepEqual(starts(), [...before, "final"]);
      assert.ok(!roles().includes("continue"));
      assert.equal(
        git(worktree, "rev-parse", "HEAD^{tree}"),
        (launchRecord(worktree).integration as { tree: string }).tree,
      );
    },
  );
}

test("removing incremental output between attempts requires fresh integration", () => {
  const { worktree, roles, retry, outcome } = timeout("wait");
  unlinkSync(join(worktree, "tsconfig.bun-check.tsbuildinfo"));
  outcome("pass");
  assertSucceeded(retry());
  assert.ok(roles().includes("continue"));
});

for (const stage of ["wait", "pass"]) {
  test(
    "malformed ignored test selection records during " +
      stage +
      " require fresh integration",
    () => {
      const { worktree, retry, outcome, roles, starts } = timeout(
        stage === "wait" ? "records-wait" : "",
      );
      const head = git(worktree, "rev-parse", "HEAD");
      const before = starts();
      outcome(stage === "pass" ? "records-pass" : "pass");
      if (stage === "pass") {
        assertStopped(retry(), "tree-changed");
        assert.equal(git(worktree, "rev-parse", "HEAD"), head);
        assert.deepEqual(starts(), [...before, "final"]);
      }
      assertSucceeded(retry());
      assert.deepEqual(
        roles().filter((role) => role === "continue"),
        ["continue"],
      );
      assert.equal(
        starts().filter((s) => s === "final").length,
        stage === "pass" ? 3 : 2,
      );
    },
  );
}

for (const mode of ["rein", "rein-pass", "stopped"]) {
  test("pinned rein affected after timeout: " + mode, () => {
    const changed = mode === "stopped";
    const { worktree, retry, outcome, roles, starts } = timeout(
      changed ? "rein-pass" : mode,
    );
    const path = join(worktree, ".rein-records", "records.json");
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
      mkdirSync(join(worktree, ".rein-records"), { recursive: true });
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
        readFileSync(join(worktree, ".rein-records/verified.json"), "utf8"),
      ).version,
      1,
    );
    assert.equal(
      roles().filter((role) => role === "continue").length,
      Number(changed),
    );
    assert.equal(
      (launchRecord(worktree).integration as { dir: string }).dir !== dir,
      changed,
    );
    if (!changed) assert.deepEqual(starts(), [...before, "final"]);
    assert.equal(
      git(worktree, "rev-parse", "HEAD^{tree}"),
      (launchRecord(worktree).integration as { tree: string }).tree,
    );
  });
}

for (const [name, initial, result] of [
  ["invalid build info", "", "invalid"],
  ["valid records without a Rein success log", "", "unlogged"],
  ["an unrelated file beside Rein records", "rein-pass", "rein-extra"],
  ["an extra Rein writer row", "rein-pass", "rein-writer"],
]) {
  test("final retry cannot commit with " + name, () => {
    const { worktree, retry, outcome } = timeout(initial);
    const head = git(worktree, "rev-parse", "HEAD");
    outcome(result);
    assertStopped(retry(), "tree-changed");
    if (result === "rein-extra")
      assert.equal(
        readFileSync(join(worktree, ".rein-records/unrelated"), "utf8"),
        "mine\n",
      );
    assert.equal(git(worktree, "rev-parse", "HEAD"), head);
  });
}

for (const seed of [false, true]) {
  test(
    "only the final check retries after " +
      (seed ? "a previous publication" : "two timeouts"),
    () => {
      const { worktree, retry, outcome, roles, starts } = timeout("rein", seed);
      const integration = () =>
        (launchRecord(worktree).integration as { dir: string }).dir;
      const dir = integration();
      const state = () => {
        const db = new DatabaseSync(
          join(worktree, ".rein-records/writers.sqlite"),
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
      assert.equal(integration(), dir);
      assert.ok(!roles().includes("continue"));
      assert.deepEqual(starts(), [
        ...before,
        ...(seed ? [] : ["final"]),
        "final",
      ]);
    },
  );
}

test("only a single new ticket can change during a logged Rein timeout", () => {
  const check = {
    outcome: "failed",
    timed_out: true,
    log_tail: "再実行: bun run check:feedback --base HEAD",
  };
  const records = (issued: number, published: number) => ({
    ".gitignore": { mode: 420, digest: "ignore" },
    "writers.sqlite": {
      mode: 420,
      writer: { issued, published },
      digest: String(issued),
    },
    "records.json": { mode: 420, digest: "tests" },
    "verified.json": { mode: 420, digest: "verified" },
  });
  const before = records(2, 2);
  const after = records(3, 2);
  assert.ok(stableRecords(before, after, check));
  assert.ok(!stableRecords(before, records(4, 2), check));
  assert.ok(!stableRecords(before, records(3, 3), check));
  assert.ok(!stableRecords(before, after, { ...check, log_tail: "" }));
  for (const name of ["records.json", "verified.json"]) {
    assert.ok(
      !stableRecords(
        before,
        { ...after, [name]: { mode: 420, digest: "changed" } },
        check,
      ),
    );
  }
});
