import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { invalidateWork } from "../../../scripts/launch/issue.ts";
import {
  type Fixture,
  launchFile,
  interceptGit,
  CLEAN_REVIEWS,
  REAGREEMENT,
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
} from "../../fixtures/launcher.ts";
import { logLines } from "../../fixtures/command.ts";
import { draft } from "../fixtures/replies.ts";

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

test("a verification stop leaves implementation unstarted", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { implement: [IMPLEMENTED], verify: [{ exit: 1 }] });
  assertStopped(startIssue(f), "verification-failed");
  const saved = launchRecord(worktreeOf(f));
  assert.equal(saved.implement, undefined);
  assert.ok(saved.verification);
});

const interruptedImplementation = replayFixture(
  (edit: boolean, again: boolean) => {
    const f = fixture();
    fakeRounds(f, {
      ...CLEAN_REVIEWS,
      verify: REAGREEMENT.verify,
      implement: [
        { exit: 1, change: edit },
        ...(again ? [{ exit: 1, change: true }] : []),
        IMPLEMENTED,
      ],
    });
    assertStopped(startIssue(f), "child-failed");
    return f;
  },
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
      const f = interruptedImplementation(edit !== "none", again);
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
        if (edit === "clean") {
          unlinkSync(file);
          unlinkSync(join(root, "result.test.ts"));
        }
        rewriteLaunch(f, (record) => ({ ...record, base }));
      } else if (changed)
        fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " new" });
      if (edit === "peer") writeFileSync(file, "peer edit\n");
      const result = changed ? startIssue(f) : resume();
      if (changed) {
        const current = launchRecord(root);
        const active = current.attempts as {
          attempt: number;
        }[];
        assert.deepEqual(
          active.map((run) => run.attempt),
          [1],
        );
        const history = current.invalidated_work as Record<string, unknown>[];
        const last = history.at(-1);
        assert.ok(last);
        assert.equal(last.reason, change);
        assert.deepEqual(last.attempts, saved.attempts);
        assert.deepEqual(last.implement, saved.implement);
        assert.deepEqual(last.verification, saved.verification);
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
        (changed ? "" : "implement 0\n") +
          "implement 1\n" +
          (again ? "implement 2\n" : ""),
      );
      if (moved)
        assert.equal(
          readFileSync(join(root, "edition.txt"), "utf8"),
          "updated",
        );
      assert.equal(
        readFileSync(join(root, "result.test.ts"), "utf8"),
        sampleTest("verify 0"),
      );
      assert.equal(
        roles().filter((r) => r === "verify").length,
        changed ? 2 : 1,
      );
      assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
    },
  );
}

const checks = (id: string) => ({
  files: { "result.test.ts": sampleTest(id) },
  reply: draft(id, "observable outcome"),
});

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
if (role === "verify")
  fs.writeFileSync(logs + "/" + role + "-prepared", JSON.stringify({
    dir: process.cwd(), installed: fs.existsSync("node_modules/support/package.json"), pinned: ["absolute","relative"].every(name => fs.existsSync(name+"/.git")),
  }));
`,
    });
    interceptGit(
      f,
      'if [ "$1" = submodule ] && [ "$2" = update ] && [ -d .git ]; then echo "$PWD" >> "$LOGS/modules"; fi',
    );
    const cli = (args: string[]) =>
      run(f, args, { GIT_ALLOW_PROTOCOL: "file" });
    const plan = assertSucceeded(
      cli(["start", "42", "--repo", f.repo, "--no-publish"]),
    );
    const result = cli((plan.next as { args: string[] }).args);
    assertSucceeded(result);
    const updates = logLines(f, "modules").filter((dir) => dir !== f.repo);
    assert.equal(updates.length, 1, updates.join("\n"));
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
    const draft = JSON.parse(
      readFileSync(join(f.logs, "verify-prepared"), "utf8"),
    );
    assert.equal(draft.installed, true);
    assert.equal(draft.pinned, true);
    for (const [name, head] of pins)
      assert.equal(git(join(draft.dir, name), "rev-parse", "HEAD"), head);
    const { dir } = launchRecord(worktreeOf(f)).integration as { dir: string };
    checkCopy(dir);
    assert.ok(!existsSync(join(dir, ".git", "refs", "remotes", "origin")));
  },
);

function rebaseIntegration(f: Fixture, root: string) {
  commitToBase(f, { "edition.txt": "updated" });
  const base = git(f.repo, "rev-parse", "HEAD");
  git(root, "rebase", base);
  rewriteLaunch(f, (record) => ({ ...record, base, reviews: undefined }));
  return base;
}

const beforeReread = replayFixture(
  (stop: "verification-failed" | "child-failed") => {
    const f = fixture();
    fakeGh(f, ISSUE_REPLY);
    fakeRounds(f, {
      ...CLEAN_REVIEWS,
      implement: [IMPLEMENTED, IMPLEMENTED],
      reread: [{ exit: 1 }],
      verify: [
        checks("old"),
        ...(stop === "verification-failed" ? [{ exit: 1 }] : []),
        checks("new"),
        checks("new"),
      ],
    });
    assertSucceeded(startIssue(f));
    const root = worktreeOf(f);
    const old = launchRecord(root);
    return { ...f, worktree: root, old };
  },
);
for (const [mode, stop, change] of [
  ["reread failure", "child-failed"],
  ["verification failure", "verification-failed"],
  ["rebased verification failure", "verification-failed", "rebase"],
  ["external edit", "child-failed", "peer"],
] as const) {
  test(
    `fresh before reread completes after ${mode}`,
    { timeout: 120000 },
    () => {
      const f = beforeReread(stop);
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
      assert.equal(
        readFileSync(join(root, "CHANGE.md"), "utf8").trim(),
        "implement 1",
      );
      assert.equal(
        readFileSync(join(root, "result.test.ts"), "utf8").trim(),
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
    const archive = readFileSync(path);
    writeFileSync(path, JSON.stringify({ ...receipt, evidence: "changed" }));
    const resumed = assertSucceeded(run(f, ["resume", root]));
    assert.equal(
      (resumed.steps as { action: string }[])[0]?.action,
      "integrate",
    );
    writeFileSync(path, archive);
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
