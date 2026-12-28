import {
  existsSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { invalidateWork } from "../../scripts/launch-state.ts";
import {
  type Fixture,
  launchFile,
  launchPathOf,
  interceptGit,
  logLines,
  CLEAN_REVIEWS,
  commitToBase,
  git,
  rewriteLaunch,
  roundCalls,
  sampleTest,
  assertStopped,
  assertSucceeded,
  fakeGh,
  fakeRounds,
  fixture,
  replayFixture,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  run,
  useLaunchFixture,
  startIssue,
  worktreeOf,
  roundWorker,
} from "../fixtures/_launch-fixture.ts";
import { draft, comparison } from "./_replies.ts";

useLaunchFixture();

for (const reason of ["agreement", "base"] as const) {
  test(`archive links the exact superseded work to the ${reason} change`, () => {
    const implement = { tree: "previous tree", session_id: "first" };
    const verification = { base: "old", dir: "previous tests" };
    const record = invalidateWork(
      { base: "new", agreement_generation: 2, implement, verification },
      reason,
      {},
    );
    assert.deepEqual(record.invalidated_work, [
      {
        reason,
        base: "old",
        issue_digest: undefined,
        agreement_generation: 2,
        implement,
        verification,
        integration: undefined,
      },
    ]);
  });
}

test("a verification stop preserves the saved implementation before any retry", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { implement: [IMPLEMENTED], verify: [{ exit: 1 }] });
  assertStopped(startIssue(f), "verification-failed");
  const saved = launchRecord(worktreeOf(f));
  assert.equal((saved.implement as { session_id: string }).session_id, "s-1");
  assert.ok((saved.implement as { tree: string }).tree);
  assert.ok(saved.verification);
});

function interruptedImplementation(edit: boolean, again: boolean) {
  const f = fixture();
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    compare: ["first", "second"].map((id) => comparison(id)),
    verify: ["old", "new"].map((session_id) => ({
      files: { "ok.test.ts": sampleTest(session_id) },
      reply: draft(session_id, "ok"),
    })),
    implement: [
      { exit: 1, change: edit },
      ...(again ? [{ exit: 1, change: true }] : []),
      IMPLEMENTED,
    ],
  });
  assertStopped(startIssue(f), "child-failed");
  return f;
}

const interruptedAfterEdit = replayFixture(() =>
  interruptedImplementation(true, false),
);

for (const [mode, change, edit] of [
  ["agreement", "agreement"],
  ["base", "base"],
  ["unchanged", "none"],
  ["no edit", "agreement", "none"],
  ["interrupted again", "agreement", "again"],
  ["peer", "agreement", "peer"],
  ["base with peer", "base", "peer"],
  ["base clean", "base", "clean"],
] as const) {
  test(
    `resume after interrupted implementation with ${mode}`,
    { timeout: 60000 },
    () => {
      const again = edit === "again";
      const moved = change === "base";
      const changed = change !== "none";
      const f =
        again || edit === "none"
          ? interruptedImplementation(edit !== "none", again)
          : interruptedAfterEdit();
      const root = worktreeOf(f);
      const saved = launchRecord(root);
      const file = join(root, "CHANGE.md");
      const resume = () => run(f, ["resume", root]);
      const roles = () => roundCalls(f).map((call) => call.role);
      if (edit !== "none")
        assert.equal(readFileSync(file, "utf8"), "implement 0\n");
      if (moved) {
        commitToBase(f, { "edition.txt": "updated" });
        const base = git(f.repo, "rev-parse", "HEAD");
        git(root, "merge", "--ff-only", base);
        if (edit === "clean") unlinkSync(file);
        rewriteLaunch(f, (record) => ({ ...record, base }));
      } else if (changed)
        fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " new" });
      if (edit === "peer") writeFileSync(file, "peer edit\n");
      const result = changed ? startIssue(f) : resume();
      if (changed) {
        const active = launchRecord(root).parallel_runs as {
          attempt: number;
        }[];
        assert.deepEqual(
          active.map((run) => run.attempt),
          [1],
        );
        const history = launchRecord(root).invalidated_work as Record<
          string,
          unknown
        >[];
        assert.deepEqual(history.at(-1)?.parallel_runs, saved.parallel_runs);
        assert.ok(
          history.some(
            (entry) =>
              entry.reason === (moved ? "base" : "agreement") &&
              JSON.stringify(entry.implement) ===
                JSON.stringify(saved.implement) &&
              JSON.stringify(entry.verification) ===
                JSON.stringify(saved.verification),
          ),
        );
      }
      if (edit === "peer") {
        for (const stop of [result, resume()])
          assert.match(
            String(assertStopped(stop, "verification-failed").detail),
            /Cannot restore implementation/,
          );
        assert.equal(readFileSync(file, "utf8"), "peer edit\n");
        assert.ok(
          !roles().some((role) => ["self", "independent"].includes(role)),
        );
        writeFileSync(file, "implement 0\n");
        assertSucceeded(resume());
        assert.equal(roles().filter((role) => role === "implement").length, 2);
      } else if (again) {
        assertStopped(result, "child-failed");
        assert.equal(readFileSync(file, "utf8"), "implement 1\n");
        assertSucceeded(resume());
      } else assertSucceeded(result);
      assert.equal(
        readFileSync(file, "utf8"),
        again
          ? "implement 1\nimplement 2\n"
          : changed
            ? "implement 1\n"
            : "implement 0\nimplement 1\n",
      );
      if (moved)
        assert.equal(
          readFileSync(join(root, "edition.txt"), "utf8"),
          "updated",
        );
      assert.equal(
        readFileSync(join(root, "ok.test.ts"), "utf8"),
        sampleTest(changed ? "new" : "old"),
      );
      for (const role of ["verify", "compare"])
        assert.equal(roles().filter((r) => r === role).length, changed ? 2 : 1);
      assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
    },
  );
}

const submittedImplementation = (reviewed: boolean) => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    implement: ["old", "new"].map((id) => ({
      files: { "CHANGE.md": id },
      reply: { session_id: id, result: id },
    })),
    verify: [
      ...(reviewed ? [] : [{ exit: 1 }]),
      {
        files: { "result.test.ts": sampleTest("retry") },
        reply: draft("retry", "observable outcome"),
      },
    ],
  });
  const first = startIssue(f);
  if (reviewed) assertSucceeded(first);
  else assertStopped(first, "verification-failed");
  return f;
};

const beforeVerificationRetry = replayFixture(() =>
  submittedImplementation(false),
);

const afterReview = replayFixture(() => submittedImplementation(true));
for (const [mode, recovery, edit] of [
  ["fresh", "fresh"],
  ["resume", "resume"],
  ["edit", "resume", "peer"],
  ["delete", "resume", "delete"],
  ["fresh with edit", "fresh", "peer"],
  ["worker edited", "resume", "worker"],
  ["fresh after review", "reviewed"],
  ["fresh after review with edit", "reviewed", "peer"],
  ["fresh late edit", "fresh", "late"],
] as const) {
  test(
    `implementation handoff checks the submitted tree on ${mode}`,
    { timeout: 60000 },
    () => {
      const reviewed = recovery === "reviewed";
      const fresh = recovery !== "resume";
      const f = reviewed ? afterReview() : beforeVerificationRetry();
      const root = worktreeOf(f);
      const file = join(root, "CHANGE.md");
      assert.equal(readFileSync(file, "utf8"), "old");
      const old = launchRecord(root);
      if (edit === "worker")
        writeFileSync(
          join((old.implement as { dir: string }).dir, "CHANGE.md"),
          "changed",
        );
      if (edit === "peer") writeFileSync(file, "peer");
      if (edit === "delete") unlinkSync(file);
      if (edit === "late")
        roundWorker(f, {
          beforeChange: `if (role === "implement") fs.writeFileSync(${JSON.stringify(file)}, "late peer");`,
        });
      const before = () => ({
        calls: roundCalls(f),
        record: launchFile(f),
        copies: readdirSync(dirname(launchPathOf(f))).sort(),
      });
      const snapshot = before();
      const result = run(f, [
        "resume",
        root,
        ...(fresh ? ["--recover", "fresh"] : []),
      ]);
      if (edit === "late") {
        assertStopped(result, "verification-failed");
        assert.equal(readFileSync(file, "utf8"), "late peer");
        assert.equal(
          roundCalls(f).filter((call) => call.role === "implement").length,
          2,
        );
        return;
      }
      if (fresh && edit === "peer") {
        assertStopped(result, "verification-failed");
        assert.equal(readFileSync(file, "utf8"), "peer");
        assert.deepEqual(before(), snapshot);
        return;
      }
      if (edit) {
        assertStopped(result, "verification-failed");
        assert.ok(
          !roundCalls(f).some((call) =>
            ["self", "independent"].includes(call.role),
          ),
        );
        if (edit === "delete") assert.equal(existsSync(file), false);
        else
          assert.equal(
            readFileSync(file, "utf8"),
            edit === "worker" ? "old" : "peer",
          );
        return;
      }
      assertSucceeded(result);
      const expected = fresh ? "new" : "old";
      const record = launchRecord(root);
      assert.equal(git(root, "show", "HEAD:CHANGE.md"), expected);
      assert.equal(
        (record.implement as { session_id: string }).session_id,
        expected,
      );
      assert.equal(
        (record.integration as { session: string }).session,
        expected,
      );
      assert.equal(
        roundCalls(f).filter((call) => call.role === "implement").length,
        fresh ? 2 : 1,
      );
      if (reviewed) {
        assert.notDeepEqual(record.integration, old.integration);
        assert.equal(record.reviews, undefined);
      }
    },
  );
}

test(
  "verification and comparison install dependencies and pin absolute and relative submodules",
  { timeout: 60000 },
  () => {
    const f = fixture();
    const dependency = fixture();
    const pins = new Map<string, string>();
    const pin = (name: string, url: string) => {
      git(
        f.repo,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        url,
        name,
      );
      pins.set(name, git(dependency.repo, "rev-parse", "HEAD"));
    };
    pin("absolute", dependency.repo);
    commitToBase(dependency, { "relative.txt": "relative" });
    git(f.root, "clone", "--bare", dependency.repo, "rel-dep");
    pin("relative", "../rel-dep");
    commitToBase(f, {
      ".gitignore": "node_modules/\n",
      "package.json": JSON.stringify({
        name: "preflight",
        private: true,
        dependencies: { support: "workspace:*" },
        workspaces: ["support"],
      }),
      "support/package.json": JSON.stringify({
        name: "support",
        version: "1.0.0",
      }),
      "bun.lock": JSON.stringify({
        lockfileVersion: 2,
        configVersion: 1,
        workspaces: {
          "": { name: "preflight", dependencies: { support: "workspace:*" } },
          support: { name: "support", version: "1.0.0" },
        },
        packages: { support: ["support@workspace:support"] },
      }),
    });
    fakeGh(f, ISSUE_REPLY);
    fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
    roundWorker(f, {
      beforeTurn: `
if (role === "verify" || role === "compare")
  fs.writeFileSync(logs + "/" + role + "-prepared", JSON.stringify({
    dir: process.cwd(), installed: fs.existsSync("node_modules/support/package.json"), pinned: ["absolute","relative"].every(name => fs.existsSync(name+"/.git")),
  }));
`,
    });
    interceptGit(
      f,
      'if [ "$1" = submodule ] && [ "$2" = update ]; then case "$PWD" in */verification-*|*/tack-integration-*) echo "$PWD" >> "$LOGS/modules";; esac; fi',
    );
    const cli = (args: string[]) =>
      run(f, args, { GIT_ALLOW_PROTOCOL: "file" });
    const plan = assertSucceeded(
      cli(["start", "42", "--repo", f.repo, "--no-publish"]),
    );
    const result = cli((plan.next as { args: string[] }).args);
    assertSucceeded(result);
    assert.equal(logLines(f, "modules").length, 1);
    const checkCopy = (dir: string) => {
      assert.ok(!existsSync(join(dir, "node_modules")));
      assert.equal(git(dir, "remote"), "");
      for (const [name, head] of pins) {
        const sub = join(dir, name);
        assert.equal(git(sub, "rev-parse", "HEAD"), head, name);
        assert.equal(
          git(sub, "rev-parse", "--absolute-git-dir"),
          join(dir, ".git", "modules", name),
        );
        assert.equal(git(sub, "status", "--porcelain"), "");
        writeFileSync(join(sub, "base.txt"), "private");
      }
    };
    for (const role of ["verify", "compare"]) {
      const { dir, installed, pinned } = JSON.parse(
        readFileSync(join(f.logs, role + "-prepared"), "utf8"),
      );
      assert.deepEqual(
        { installed, pinned },
        { installed: true, pinned: true },
        role,
      );
      checkCopy(dir);
    }
    const { dir } = launchRecord(worktreeOf(f)).integration as { dir: string };
    checkCopy(dir);
    assert.ok(!existsSync(join(dir, ".git", "refs", "remotes", "origin")));
  },
);

const appliedBeforeCompletion = replayFixture(() => appliedIntegration(false));
for (const edited of [false, true]) {
  test(
    `resume from an applied integration before completion, edited=${edited}`,
    { timeout: 60000 },
    () => {
      const f = appliedBeforeCompletion();
      const { worktree: root, resume } = f;
      if (edited) writeFileSync(join(root, "CHANGE.md"), "peer");
      const copies = () =>
        readdirSync(dirname(launchPathOf(f)))
          .filter((name) => name.startsWith("verification-"))
          .sort();
      const before = copies();
      const result = resume();
      if (edited) {
        const stopped = assertStopped(result, "verification-failed");
        assert.match(String(stopped.detail), /Working tree no longer matches/);
        assert.deepEqual(copies(), before);
        assert.equal(readFileSync(join(root, "CHANGE.md"), "utf8"), "peer");
      } else {
        assertSucceeded(result);
        assert.equal(
          readFileSync(join(root, "ok.test.ts"), "utf8"),
          sampleTest("v0"),
        );
      }
      for (const role of ["implement", "verify", "compare"])
        assert.equal(roundCalls(f).filter((c) => c.role === role).length, 1);
    },
  );
}

const branch = sampleTest("branch");
function startIntegration(mode: "conflict" | "interrupt" | "reread") {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, {
    implement: [
      mode === "conflict"
        ? { ...IMPLEMENTED, files: { "ok.test.ts": branch } }
        : IMPLEMENTED,
      IMPLEMENTED,
    ],
    verify: ["v0", "v1"].map((session_id) => ({
      files: {
        "ok.test.ts": sampleTest(mode === "reread" ? "same" : session_id),
      },
      reply: draft(session_id, "ok"),
    })),
    compare: ["c0", "c1"].map((id) => comparison(id)),
    reread: [{ ...IMPLEMENTED, change: false }],
    self: CLEAN_REVIEWS.self.concat(CLEAN_REVIEWS.self),
    independent: CLEAN_REVIEWS.independent.concat(CLEAN_REVIEWS.independent),
  });
  if (mode === "interrupt")
    writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
  const first = startIssue(f);
  const root = worktreeOf(f);
  const resume = () => run(f, ["resume", root]);

  return { ...f, first, worktree: root, resume };
}

function rebaseIntegration(f: Fixture, root: string) {
  commitToBase(f, { "edition.txt": "updated" });
  const base = git(f.repo, "rev-parse", "HEAD");
  git(root, "rebase", base);
  rewriteLaunch(f, (record) => ({ ...record, base, reviews: undefined }));
  return base;
}

test(
  "applied integration retains its restoration source on reread fresh",
  { timeout: 120000 },
  () => {
    const f = startIntegration("reread");
    const { first, worktree: root } = f;
    assertSucceeded(first);
    const base = rebaseIntegration(f, root);
    fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " updated" });
    assertSucceeded(startIssue(f));
    const record = launchRecord(root);
    assert.equal((record.integration as { base: string }).base, base);
    assert.notEqual((record.implement as { base: string }).base, base);
    assertSucceeded(run(f, ["resume", root, "--recover", "fresh"]));
    assert.equal(git(root, "show", "HEAD:edition.txt"), "updated");
    assert.equal(git(root, "show", "HEAD:CHANGE.md"), "implement 1");
  },
);

function appliedIntegration(manual: boolean) {
  const f = startIntegration(manual ? "conflict" : "interrupt");
  const { first, worktree: root, resume } = f;
  assertStopped(first, manual ? "test-conflict" : "verification-failed");
  const pending = launchRecord(root);
  if (manual) {
    writeFileSync(join(root, "branch.test.ts"), branch);
    writeFileSync(join(root, "ok.test.ts"), sampleTest("v0"));
  }
  assertSucceeded(resume());
  const { integration } = launchRecord(root);
  rewriteLaunch(f, () => ({
    ...pending,
    integration,
    test_conflict: undefined,
  }));

  return { ...f, pending, integration };
}

const manualIntegration = replayFixture(() => appliedIntegration(true));
for (const mode of ["manual", "manual edited", "manual stale receipt"]) {
  test(
    "applied integration retains its restoration source on " + mode,
    { timeout: 120000 },
    () => {
      const f = manualIntegration();
      const { pending, integration, worktree: root, resume } = f;
      if (mode === "manual stale receipt") {
        const stale = {
          ...pending,
          integration,
          agreement_generation: Number(pending.agreement_generation ?? 0) + 1,
        };
        assert.equal(
          invalidateWork(stale, "base", {}).previous_implementation,
          pending.delivered_implementation,
        );
        rewriteLaunch(f, () => ({
          ...pending,
          integration: { ...(integration as object), generation: -1 },
          test_conflict: undefined,
        }));
        assertStopped(resume(), "verification-failed");
      } else if (mode === "manual edited") {
        writeFileSync(join(root, "CHANGE.md"), "peer");
        assertStopped(resume(), "verification-failed");
        assert.equal(readFileSync(join(root, "CHANGE.md"), "utf8"), "peer");
      } else assertSucceeded(resume());
      assert.equal(readFileSync(join(root, "branch.test.ts"), "utf8"), branch);
      assert.equal(
        roundCalls(f).filter((c) => c.role === "implement").length,
        1,
      );
    },
  );
}

test(
  "applied integration retains its restoration source on reagree",
  { timeout: 120000 },
  () => {
    const f = appliedBeforeCompletion();
    const { integration, worktree: root } = f;
    fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " updated" });
    assertSucceeded(startIssue(f));
    assert.equal(git(root, "show", "HEAD:ok.test.ts"), sampleTest("v1").trim());
    assert.equal(git(root, "show", "HEAD:CHANGE.md"), "implement 1");
    assert.deepEqual(
      (launchRecord(root).invalidated_work as { integration: unknown }[])[0]
        ?.integration,
      integration,
    );
  },
);

const beforeReread = (failedVerification: boolean) =>
  replayFixture(() => {
    const f = fixture();
    fakeGh(f, ISSUE_REPLY);
    fakeRounds(f, {
      ...CLEAN_REVIEWS,
      implement: [IMPLEMENTED, IMPLEMENTED],
      reread: [{ exit: 1 }],
      verify: ["old", ...(failedVerification ? ["failed"] : []), "new"].map(
        (session_id) =>
          session_id === "failed"
            ? { exit: 1 }
            : {
                files: { "result.test.ts": sampleTest(session_id) },
                reply: draft(session_id, "observable outcome"),
              },
      ),
      compare: ["first", "second"].map((id) => comparison(id)),
    });
    assertSucceeded(startIssue(f));
    const root = worktreeOf(f);
    const old = launchRecord(root);
    return { ...f, worktree: root, old };
  });
const rereadReady = beforeReread(false);
const verificationReady = beforeReread(true);
for (const [mode, restore, stop, change] of [
  ["reread failure", rereadReady, "child-failed"],
  ["verification failure", verificationReady, "verification-failed"],
  [
    "rebased verification failure",
    verificationReady,
    "verification-failed",
    "rebase",
  ],
  ["external edit", rereadReady, "child-failed", "peer"],
] as const) {
  test(
    `fresh before reread completes after ${mode}`,
    { timeout: 120000 },
    () => {
      const f = restore();
      const { worktree: root, old } = f;
      const moved = change === "rebase";
      if (moved) rebaseIntegration(f, root);
      fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " updated" });
      assertStopped(startIssue(f), stop);
      const fresh = () => run(f, ["resume", root, "--recover", "fresh"]);
      if (change === "peer") {
        const file = join(root, "CHANGE.md");
        writeFileSync(file, "peer");
        const before = launchFile(f);
        const calls = roundCalls(f);
        assertStopped(fresh(), "verification-failed");
        assert.equal(launchFile(f), before);
        assert.deepEqual(roundCalls(f), calls);
        assert.equal(readFileSync(file, "utf8"), "peer");
        return;
      }
      assertSucceeded(fresh());
      assert.equal(git(root, "show", "HEAD:CHANGE.md"), "implement 1");
      assert.equal(
        git(root, "show", "HEAD:result.test.ts"),
        sampleTest("new").trim(),
      );
      if (moved) assert.equal(git(root, "show", "HEAD:edition.txt"), "updated");
      const record = launchRecord(root);
      assert.equal(
        (record.integration as { generation: number }).generation,
        record.agreement_generation,
      );
      assert.notEqual(record.agreement_generation, old.agreement_generation);
      assert.deepEqual(
        (record.invalidated_work as { integration: unknown }[])[0]?.integration,
        old.integration,
      );
    },
  );
}

test(
  "resume rechecks an inconsistent or missing integration receipt before accepting",
  { timeout: 120000 },
  () => {
    const f = fixture();
    fakeGh(f, ISSUE_REPLY);
    fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
    assertSucceeded(startIssue(f));
    const root = worktreeOf(f);
    const original = JSON.parse(launchFile(f));
    const receipt = original.integration as Record<string, unknown>;
    const path = join(String(receipt.dir), ".git", "integration.json");
    for (const change of [
      { session: "other" },
      { passed: false },
      { outcome: "repair" },
      { evidence: "" },
      null,
    ]) {
      if (!change) unlinkSync(path);
      else if (!("session" in change))
        writeFileSync(path, JSON.stringify({ ...receipt, ...change }));
      rewriteLaunch(f, () => ({
        ...original,
        integration: { ...receipt, ...change },
      }));
      const result = assertSucceeded(run(f, ["resume", root]));
      assert.equal(
        (result.steps as { action: string }[])[0]?.action,
        "integrate",
        JSON.stringify(change),
      );
    }
  },
);
