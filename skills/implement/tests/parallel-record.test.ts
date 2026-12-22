/// <reference types="node" />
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
import { invalidateWork } from "../scripts/launch-state.ts";
import {
  type Fixture,
  launchFile,
  launchPathOf,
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
  reused,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  run,
  useLaunchFixture,
  worktreeOf,
  writeCommand,
} from "./_launch-fixture.ts";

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
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertStopped(
    run(f, (plan.next as { args: string[] }).args),
    "verification-failed",
  );
  const saved = launchRecord(worktreeOf(f));
  assert.equal((saved.implement as { session_id: string }).session_id, "s-1");
  assert.ok((saved.implement as { tree: string }).tree);
  assert.ok(saved.verification);
});

function startIssue(f: Fixture) {
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  return run(f, (plan.next as { args: string[] }).args);
}

function interruptedImplementation(edit: boolean, again: boolean) {
  const f = fixture();
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    compare: ["first", "second"].map((session_id) => ({
      reply: {
        session_id,
        result: JSON.stringify({ reason: "ok", findings: [] }),
      },
    })),
    verify: ["old", "new"].map((session_id) => ({
      files: { "ok.test.ts": sampleTest(session_id) },
      reply: {
        session_id,
        result: JSON.stringify({ expected: "ok", findings: [] }),
      },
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

for (const mode of [
  "agreement",
  "base",
  "unchanged",
  "no edit",
  "interrupted again",
  "peer",
  "base with peer",
  "base clean",
]) {
  test(
    `resume after interrupted implementation with ${mode}`,
    { timeout: 60000 },
    () => {
      const again = mode === "interrupted again";
      const moved = mode.startsWith("base");
      const changed = mode !== "unchanged";
      const f =
        again || mode === "no edit"
          ? interruptedImplementation(mode !== "no edit", again)
          : interruptedAfterEdit();
      const root = worktreeOf(f);
      const saved = launchRecord(root);
      const file = join(root, "CHANGE.md");
      const resume = () => run(f, ["resume", root]);
      const roles = () => roundCalls(f).map((call) => call.role);
      if (mode !== "no edit")
        assert.equal(readFileSync(file, "utf8"), "implement 0\n");
      if (moved) {
        commitToBase(f, { "edition.txt": "updated" });
        const base = git(f.repo, "rev-parse", "HEAD");
        git(root, "merge", "--ff-only", base);
        if (mode === "base clean") unlinkSync(file);
        rewriteLaunch(f, (record) => ({ ...record, base }));
      } else if (changed)
        fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " new" });
      if (mode.includes("peer")) writeFileSync(file, "peer edit\n");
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
      if (mode.includes("peer")) {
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
        reply: {
          session_id: "retry",
          result: JSON.stringify({
            expected: "observable outcome",
            findings: [],
          }),
        },
      },
    ],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  const first = run(f, (plan.next as { args: string[] }).args);
  if (reviewed) assertSucceeded(first);
  else assertStopped(first, "verification-failed");
  return f;
};

const beforeVerificationRetry = reused("before-verification-retry", () =>
  submittedImplementation(false),
);

for (const mode of [
  "fresh",
  "resume",
  "edit",
  "delete",
  "fresh with edit",
  "worker edited",
  "fresh after review",
  "fresh after review with edit",
  "fresh late edit",
]) {
  test(
    `implementation handoff checks the submitted tree on ${mode}`,
    { timeout: 60000 },
    () => {
      const reviewed = mode.startsWith("fresh after review");
      const fresh = mode.startsWith("fresh");
      const f = reviewed
        ? submittedImplementation(true)
        : beforeVerificationRetry();
      const root = worktreeOf(f);
      const file = join(root, "CHANGE.md");
      assert.equal(readFileSync(file, "utf8"), "old");
      const old = launchRecord(root);
      if (mode === "worker edited")
        writeFileSync(
          join((old.implement as { dir: string }).dir, "CHANGE.md"),
          "changed",
        );
      if (mode === "edit" || mode.endsWith("with edit"))
        writeFileSync(file, "peer");
      if (mode === "delete") unlinkSync(file);
      if (mode === "fresh late edit") {
        const agent = join(f.bin, "claude");
        writeCommand(
          agent,
          readFileSync(agent, "utf8").replace(
            "if (turn.change)",
            `if (role === "implement") fs.writeFileSync(${JSON.stringify(file)}, "late peer"); if (turn.change)`,
          ),
        );
      }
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
      if (mode === "fresh late edit") {
        assertStopped(result, "verification-failed");
        assert.equal(readFileSync(file, "utf8"), "late peer");
        assert.equal(
          roundCalls(f).filter((call) => call.role === "implement").length,
          2,
        );
        return;
      }
      if (mode.endsWith("with edit")) {
        assertStopped(result, "verification-failed");
        assert.equal(readFileSync(file, "utf8"), "peer");
        assert.deepEqual(before(), snapshot);
        return;
      }
      if (["edit", "delete", "worker edited"].includes(mode)) {
        assertStopped(result, "verification-failed");
        assert.ok(
          !roundCalls(f).some((call) =>
            ["self", "independent"].includes(call.role),
          ),
        );
        if (mode === "delete") assert.equal(existsSync(file), false);
        else
          assert.equal(
            readFileSync(file, "utf8"),
            mode === "worker edited" ? "old" : "peer",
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

for (const relative of [false, true])
  test(
    `verification and comparison receive installed dependencies and the pinned submodule, relative=${relative}`,
    { timeout: 60000 },
    () => {
      const f = fixture();
      const dependency = fixture();
      if (relative) git(f.root, "clone", "--bare", dependency.repo, "rel-dep");
      git(
        f.repo,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        relative ? "../rel-dep" : dependency.repo,
        "vendor",
      );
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
      const agent = join(f.bin, "claude");
      writeCommand(
        agent,
        readFileSync(agent, "utf8").replace(
          "const role = roleOf();",
          `
const role = roleOf();
if (role === "verify" || role === "compare")
  fs.writeFileSync(logs + "/" + role + "-prepared", JSON.stringify({
    dir: process.cwd(), installed: fs.existsSync("node_modules/support/package.json"), pinned: fs.existsSync("vendor/.git"),
  }));
`,
        ),
      );
      const cli = (args: string[]) =>
        run(f, args, { GIT_ALLOW_PROTOCOL: "file" });
      const plan = assertSucceeded(
        cli(["start", "42", "--repo", f.repo, "--no-publish"]),
      );
      const result = cli((plan.next as { args: string[] }).args);
      assertSucceeded(result);
      for (const role of ["verify", "compare"]) {
        const { dir, installed, pinned } = JSON.parse(
          readFileSync(join(f.logs, role + "-prepared"), "utf8"),
        );
        assert.deepEqual(
          { installed, pinned },
          { installed: true, pinned: true },
          role,
        );
        assert.equal(git(dir, "remote"), "");
        assert.equal(
          git(join(dir, "vendor"), "rev-parse", "HEAD"),
          git(dependency.repo, "rev-parse", "HEAD"),
        );
      }
      const { dir } = launchRecord(worktreeOf(f)).integration as {
        dir: string;
      };
      assert.equal(
        git(join(dir, "vendor"), "rev-parse", "HEAD"),
        git(dependency.repo, "rev-parse", "HEAD"),
      );
      assert.equal(git(dir, "remote"), "");
      assert.ok(!existsSync(join(dir, ".git", "refs", "remotes", "origin")));
    },
  );

for (const edited of [false, true]) {
  test(
    `resume from an applied integration before completion, edited=${edited}`,
    { timeout: 60000 },
    () => {
      const f = fixture();
      fakeGh(f, ISSUE_REPLY);
      fakeRounds(f, {
        implement: [IMPLEMENTED],
        self: CLEAN_REVIEWS.self.concat(CLEAN_REVIEWS.self),
        independent: CLEAN_REVIEWS.independent.concat(
          CLEAN_REVIEWS.independent,
        ),
      });
      writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
      const plan = assertSucceeded(
        run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
      );
      assertStopped(
        run(f, (plan.next as { args: string[] }).args),
        "verification-failed",
      );
      const root = worktreeOf(f);
      const pending = launchRecord(root);
      const resume = () => run(f, ["resume", root]);
      assertSucceeded(resume());
      const { integration } = launchRecord(root);
      rewriteLaunch(f, () => ({ ...pending, integration }));
      if (edited) writeFileSync(join(root, "CHANGE.md"), "peer");
      const result = resume();
      if (edited) {
        assertStopped(result, "verification-failed");
        assert.equal(readFileSync(join(root, "CHANGE.md"), "utf8"), "peer");
      } else {
        assertSucceeded(result);
        assert.equal(
          readFileSync(join(root, "result.test.ts"), "utf8"),
          sampleTest("verify 0"),
        );
      }
      for (const role of ["implement", "verify", "compare"])
        assert.equal(roundCalls(f).filter((c) => c.role === role).length, 1);
    },
  );
}

for (const mode of [
  "reagree",
  "manual",
  "manual edited",
  "manual stale receipt",
  "reread fresh",
]) {
  test(
    `applied integration retains its restoration source on ${mode}`,
    { timeout: 120000 },
    () => {
      const f = fixture();
      const manual = mode.startsWith("manual");
      const branch = sampleTest("branch");
      fakeGh(f, ISSUE_REPLY);
      fakeRounds(f, {
        implement: [
          manual
            ? { ...IMPLEMENTED, files: { "ok.test.ts": branch } }
            : IMPLEMENTED,
          IMPLEMENTED,
        ],
        verify: ["v0", "v1"].map((session_id) => ({
          files: {
            "ok.test.ts": sampleTest(
              mode === "reread fresh" ? "same" : session_id,
            ),
          },
          reply: {
            session_id,
            result: JSON.stringify({ expected: "ok", findings: [] }),
          },
        })),
        compare: ["c0", "c1"].map((session_id) => ({
          reply: {
            session_id,
            result: JSON.stringify({ reason: "ok", findings: [] }),
          },
        })),
        reread: [{ ...IMPLEMENTED, change: false }],
        self: CLEAN_REVIEWS.self.concat(CLEAN_REVIEWS.self),
        independent: CLEAN_REVIEWS.independent.concat(
          CLEAN_REVIEWS.independent,
        ),
      });
      const start = () => {
        const plan = assertSucceeded(
          run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
        );
        return run(f, (plan.next as { args: string[] }).args);
      };
      const reread = mode === "reread fresh";
      if (!manual && !reread)
        writeFileSync(join(f.logs, "interrupt-mapping"), "implement");
      const first = start();
      const root = worktreeOf(f);
      const resume = () => run(f, ["resume", root]);
      if (reread) {
        assertSucceeded(first);
        commitToBase(f, { "edition.txt": "updated" });
        const base = git(f.repo, "rev-parse", "HEAD");
        git(root, "rebase", base);
        rewriteLaunch(f, (record) => ({ ...record, base, reviews: undefined }));
        fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " updated" });
        assertSucceeded(start());
        const record = launchRecord(root);
        assert.equal((record.integration as { base: string }).base, base);
        assert.notEqual((record.implement as { base: string }).base, base);
        assertSucceeded(run(f, ["resume", root, "--recover", "fresh"]));
        assert.equal(git(root, "show", "HEAD:edition.txt"), "updated");
        assert.equal(git(root, "show", "HEAD:CHANGE.md"), "implement 1");
        return;
      }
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
      if (manual) {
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
        assert.equal(
          readFileSync(join(root, "branch.test.ts"), "utf8"),
          branch,
        );
        assert.equal(
          roundCalls(f).filter((c) => c.role === "implement").length,
          1,
        );
      } else {
        fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " updated" });
        assertSucceeded(start());
        assert.equal(
          git(root, "show", "HEAD:ok.test.ts"),
          sampleTest("v1").trim(),
        );
        assert.equal(git(root, "show", "HEAD:CHANGE.md"), "implement 1");
        assert.deepEqual(
          (launchRecord(root).invalidated_work as { integration: unknown }[])[0]
            ?.integration,
          integration,
        );
      }
    },
  );
}

for (const mode of [
  "reread failure",
  "verification failure",
  "rebased verification failure",
  "external edit",
]) {
  test(
    `fresh before reread completes after ${mode}`,
    { timeout: 120000 },
    () => {
      const f = fixture();
      const moved = mode.startsWith("rebased");
      const failedVerification = mode.includes("verification");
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
                  reply: {
                    session_id,
                    result: JSON.stringify({
                      expected: "observable outcome",
                      findings: [],
                    }),
                  },
                },
        ),
        compare: ["first", "second"].map((session_id) => ({
          reply: {
            session_id,
            result: JSON.stringify({ reason: "ok", findings: [] }),
          },
        })),
      });
      const start = () => {
        const plan = assertSucceeded(
          run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
        );
        return run(f, (plan.next as { args: string[] }).args);
      };
      assertSucceeded(start());
      const root = worktreeOf(f);
      const old = launchRecord(root);
      if (moved) {
        commitToBase(f, { "edition.txt": "updated" });
        const base = git(f.repo, "rev-parse", "HEAD");
        git(root, "rebase", base);
        rewriteLaunch(f, (record) => ({ ...record, base, reviews: undefined }));
      }
      fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " updated" });
      assertStopped(
        start(),
        failedVerification ? "verification-failed" : "child-failed",
      );
      const fresh = () => run(f, ["resume", root, "--recover", "fresh"]);
      if (mode === "external edit") {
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
    const original = launchRecord(root);
    const receipt = original.integration as Record<string, unknown>;
    for (const change of [{ session: "other" }, { passed: false }, null]) {
      if (!change)
        unlinkSync(join(String(receipt.dir), ".git", "integration.json"));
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
