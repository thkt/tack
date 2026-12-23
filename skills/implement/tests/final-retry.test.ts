/// <reference types="node" />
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
} from "./_launch-fixture.ts";
import { setup } from "./_verification.ts";
import { stableRecords } from "../scripts/retry.ts";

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
  if (seed) {
    const script = join(f.bin, "claude");
    writeFileSync(
      script,
      readFileSync(script, "utf8").replace(
        "const role = roleOf();",
        `
const role = roleOf();
if (role === "implement") {
  for (let i = 0; i < 2; i++) require("node:child_process").execFileSync(${JSON.stringify(rein)}, ["affected", "--base", "HEAD~1"], {
    cwd: ${JSON.stringify(worktree)}, env: { ...process.env, REIN_FULL: "1", REIN_BASE: undefined },
  });
}`,
      ),
    );
  }
  if (output === "overflow") {
    const script = join(f.bin, "claude");
    writeFileSync(
      script,
      readFileSync(script, "utf8").replace(
        'fs.writeFileSync(logs+"/mapping-input"',
        `
  Object.assign(data, JSON.parse(fs.readFileSync(data.omittedInput, "utf8")));
  fs.writeFileSync(logs+"/mapping-input"`,
      ),
    );
  }
  const bun = join(f.bin, "bun");
  writeFileSync(
    bun,
    readFileSync(bun, "utf8").replace(
      "exec ",
      `if [ "$1" = run ] && [ "$2" = check:feedback ]; then
  case "$PWD" in */tack-verify-*/repo) exec "$NODE" "$@";; esac
  echo final >> "$LOGS/starts"
  result=$(cat "$LOGS/outcome")
  if [ "${output}" = rein-writer ] && [ "$result" = pass ]; then
    "$NODE" "$@" || exit 1
    exec "$NODE" -e 'new (require("node:sqlite").DatabaseSync)(".rein-records/writers.sqlite").exec("INSERT INTO verification VALUES (2, 1, 1)")'
  fi
  if [ "${output}" = rein-extra ] && [ "$result" = pass ]; then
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
  if [ "${output}" = "records-$result" ]; then
    mkdir -p .rein-records
    echo '*' > .rein-records/.gitignore
    echo '{}' > .rein-records/records.json
  fi
  if [ "${output}" = leftover ] && [ "$result" = wait ]; then echo mine > leftover.tmp; fi
  if [ "${output}" = invalid ] && [ "$result" = pass ]; then
    printf 'bun check\\000truncated' > tsconfig.bun-check.tsbuildinfo
  fi
  case "$result" in wait) echo ready > "$LOGS/final-ready"; exec sleep 10;; fail) exit 1;; esac
  exit 0
fi
if [ "$1" = test ]; then echo "$PWD $2" >> "$LOGS/starts"; fi
exec `,
    ),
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

const timeouts = new Map<string, () => ReturnType<typeof buildTimeout>>();
const timeout = (output = "", seed = false) =>
  timeouts.getOrInsertComputed(JSON.stringify([output, seed]), () =>
    replayFixture(() => buildTimeout(output, seed)),
  )();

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

const originals = ["mapping.json", "independentDir", "branchDir"];
for (const operation of ["changed", "missing"]) {
  const changes =
    operation === "missing"
      ? originals
      : [
          ...originals,
          "original.json",
          "integration.json",
          "dependency",
          "environment",
        ];
  for (const change of changes) {
    test("repeat integration after " + operation + " " + change, () => {
      const { worktree, retry, outcome, roles, starts } = timeout();
      const before = starts().length;
      const dir = (launchRecord(worktree).integration as { dir: string }).dir;
      if (change === "dependency") {
        mkdirSync(join(worktree, "node_modules"), { recursive: true });
        writeFileSync(join(worktree, "node_modules/extra.js"), "changed");
      } else if (change !== "environment") {
        const original = JSON.parse(
          readFileSync(join(dir, ".git", "original.json"), "utf8"),
        );
        const path = change.endsWith("Dir")
          ? join(original[change], ".git", "runs.json")
          : join(dir, ".git", change);
        if (operation === "missing") unlinkSync(path);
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

test("an unrecognized ignored file at the build info path cannot authorize a commit", () => {
  const { worktree, retry, outcome } = timeout("invalid");
  const head = git(worktree, "rev-parse", "HEAD");
  outcome("pass");
  assertStopped(retry(), "tree-changed");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
});

for (const stage of ["wait", "pass"]) {
  test(
    "malformed ignored test selection records during " +
      stage +
      " require fresh integration",
    () => {
      const { worktree, retry, outcome, roles, starts } = timeout(
        "records-" + stage,
      );
      const head = git(worktree, "rev-parse", "HEAD");
      const before = starts();
      outcome("pass");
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

test("pinned rein affected cannot hide an unrelated file beside its successful records", () => {
  const { worktree, retry, outcome } = timeout("rein-extra");
  const head = git(worktree, "rev-parse", "HEAD");
  outcome("pass");
  assertStopped(retry(), "tree-changed");
  assert.equal(
    readFileSync(join(worktree, ".rein-records/unrelated"), "utf8"),
    "mine\n",
  );
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
});

test("pinned rein cannot hide another row in its writer database during a retry", () => {
  const { worktree, retry, outcome } = timeout("rein-writer");
  const head = git(worktree, "rev-parse", "HEAD");
  outcome("pass");
  assertStopped(retry(), "tree-changed");
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
});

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
