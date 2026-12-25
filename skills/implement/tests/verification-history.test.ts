/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import {
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeGh,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  roundCalls,
  run,
  useLaunchFixture,
  startIssue,
  worktreeOf,
} from "./_launch-fixture.ts";
import {
  rechecked,
  finding,
  draft,
  comparison,
  resolved,
} from "./_verification-replies.ts";
import {
  completedVerification,
  setup,
  passing,
  legacyMatch,
} from "./_verification.ts";

useLaunchFixture();

for (const point of ["before review", "after review", "completion"]) {
  test(
    "A to B to A at " + point + " invalidates verification, reread and review",
    () => {
      const issue = { ...ISSUE_REPLY, title: "changed title" };
      const clean = CLEAN_REVIEWS.self[0]!;
      const { f, worktree, start, resume } = setup({
        verify: [0, 1].map((n) => ({
          files: { "known.test.ts": passing },
          reply: draft("v" + n, "known"),
        })),
        compare: [comparison("c"), comparison("new")],
        reread: [{ ...IMPLEMENTED, change: false }],
        self: [
          clean,
          { ...clean, ...(point === "after review" ? { issue } : {}) },
          clean,
        ],
        independent: Array(3).fill(CLEAN_REVIEWS.independent[0]),
      });
      assertSucceeded(start());
      if (point !== "after review") fakeGh(f, issue);
      assertStopped(
        point === "completion"
          ? resume()
          : run(f, ["resume", worktree, "--recover", "review"]),
        "requirements-changed",
      );
      const invalidated = launchRecord(worktree);
      assert.equal(invalidated.agreement_generation, 1);
      fakeGh(f, ISSUE_REPLY);
      assertSucceeded(resume());
      const latest = launchRecord(worktree);
      assert.equal(
        (latest.verification as { session_id: string }).session_id,
        "v1",
      );
      assert.equal(
        (latest.reviews as { agreement_generation: number }[]).at(-1)
          ?.agreement_generation,
        1,
      );
      assert.ok(roundCalls(f).some((c) => c.role === "reread"));
    },
  );
}

test("a refused draft retains valid evidence and test bytes for a reasoned recovery", () => {
  const pending = finding("question", "ten included or excluded");
  const { start, resume, f, read, roles } = setup({
    verify: [
      {
        files: { "known.test.ts": passing, "product.ts": "excluded" },
        reply: draft("bad", "known", [pending, {}]),
      },
      { reply: draft("new", "known") },
      { reply: draft("fixed", "ten is included by the inclusive bound") },
    ],
    compare: [comparison("c"), resolved("again", "ten", "inclusive bound")],
  });
  assertStopped(start(), "verification-conflict");
  assertSucceeded(resume());
  assert.equal(read("known.test.ts"), passing);
  for (const name of ["verify-1", "compare-0", "verify-2", "compare-1"]) {
    const prompt = readFileSync(join(f.logs, name + "-stdin"), "utf8");
    assert.ok(prompt.includes(pending.example));
    assert.doesNotMatch(prompt, /product\.ts/);
  }
  const calls = roles().slice(0, 6);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assert.deepEqual(
    calls.filter((role) => role !== "implement"),
    ["verify", "verify", "compare", "verify", "compare"],
  );
});

test("a recovery cannot replace tests from a refused draft", () => {
  const { start, resume, roles } = setup({
    verify: [
      {
        files: { "known.test.ts": passing },
        reply: draft("invalid", "known", [{}]),
      },
      {
        files: { "known.test.ts": "replacement" },
        reply: draft("retry", "known"),
      },
      { reply: draft("recover", "known") },
    ],
    compare: [comparison("checked")],
  });
  assertStopped(start(), "verification-failed");
  assert.match(
    String(assertStopped(resume(), "verification-failed").detail),
    /restored tests/,
  );
  assert.ok(!roles().includes("compare"));
  assertSucceeded(resume());
});

const archivedVerification = (
  worktree: string,
  detail: unknown,
  dirs: string[],
) => {
  const saved = launchRecord(worktree).invalidated_verification_dirs;
  assert.deepEqual(saved, dirs);
  for (const dir of saved) assert.ok(String(detail).includes(dir));
};

type HistoricalVerification = {
  history: { original: { dir: string }; correction?: { dir: string } };
  seal: string;
};

const assertHistory = (dir: string, before: HistoricalVerification) => {
  const record = JSON.parse(
    readFileSync(join(dir, ".git", "verification.json"), "utf8"),
  );
  assert.deepEqual(record.history, before.history);
  assert.equal(record.seal, before.seal);
};

const reviewed = completedVerification({
  verify: [0, 1].map((n) => ({
    files: { "known.test.ts": passing },
    reply: draft("v" + n, "known"),
  })),
  compare: [comparison("c"), comparison("new")],
  reread: [{ ...IMPLEMENTED, change: false }],
  self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
  independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
});

test("return after completed review requires a new comparison and review", () => {
  const f = reviewed();
  const worktree = worktreeOf(f);
  const resume = () => run(f, ["resume", worktree]);
  rewriteLaunch(f, (stored) => ({ ...stored, no_publish: false }));
  const accepted = launchRecord(worktree);
  fakeGh(f, { ...ISSUE_REPLY, title: ISSUE_REPLY.title + " changed" });
  assertStopped(
    run(f, { action: "publishable", worktree }),
    "requirements-changed",
  );
  assert.deepEqual(launchRecord(worktree), accepted);
  rewriteLaunch(f, (stored) => ({ ...stored, no_publish: true }));
  assertStopped(resume(), "requirements-changed");
  fakeGh(f, ISSUE_REPLY);
  assertSucceeded(resume());
  const record = launchRecord(worktree);
  assert.equal((record.reviews as unknown[]).length, 2);
  assert.equal(
    (record.verification as { history: { comparison: { session_id: string } } })
      .history.comparison.session_id,
    "new",
  );
});

for (const action of ["publish", "ready", "published"] as const) {
  test(
    "read-only checks preserve bytes and only " +
      action +
      " invalidates the old agreement",
    () => {
      const f = reviewed();
      const worktree = worktreeOf(f);
      rewriteLaunch(f, (stored) => ({ ...stored, no_publish: false }));
      fakeGh(f, { ...ISSUE_REPLY, title: "B" });
      const path = preparedAt(worktree)!.launchPath;
      const bytes = readFileSync(path);
      assertSucceeded(run(f, ["resume", worktree, "--inspect", "local"]));
      assert.deepEqual(readFileSync(path), bytes);
      assertStopped(
        run(f, ["resume", worktree, "--inspect", "publication"]),
        "requirements-changed",
      );
      assert.deepEqual(readFileSync(path), bytes);
      const before = launchRecord(worktree)
        .verification as HistoricalVerification;
      const stop = assertStopped(
        run(f, { action, worktree, bodyDigest: "unused" }),
        "requirements-changed",
      );
      archivedVerification(worktree, stop.detail, [
        before.history.original.dir,
      ]);
      assertHistory(before.history.original.dir, before);
      assert.equal(launchRecord(worktree).agreement_generation, 1);
      rewriteLaunch(f, (stored) => ({ ...stored, no_publish: true }));
      fakeGh(f, ISSUE_REPLY);
      assertSucceeded(run(f, ["resume", worktree]));
      const record = launchRecord(worktree);
      assert.deepEqual(record.invalidated_verification_dirs, [
        before.history.original.dir,
      ]);
      assert.equal(
        (record.verification as { session_id: string }).session_id,
        "v1",
      );
      assert.equal(
        (record.reviews as { agreement_generation: number }[]).at(-1)
          ?.agreement_generation,
        1,
      );
    },
  );
}

test("drift preserves the rechecked conflict through implementation and a second invalidation", () => {
  const question = finding("question", "accept or reject input 7");
  const { f, start, resume, worktree } = setup({
    implement: [IMPLEMENTED, IMPLEMENTED],
    verify: [
      { reply: draft("v", "", [question]) },
      { reply: draft("v2", "", [question]) },
      { files: { "known.test.ts": passing }, reply: draft("new", "known") },
    ],
    compare: [comparison("c", question), rechecked("c2"), comparison("fresh")],
  });
  assertStopped(start(), "verification-conflict");
  const dirs: string[] = [];
  const invalidate = () => {
    const before = launchRecord(worktree)
      .verification as HistoricalVerification;
    dirs.push(before.history.original.dir);
    if (before.history.correction) dirs.push(before.history.correction.dir);
    fakeGh(f, { ...ISSUE_REPLY, title: "B" });
    archivedVerification(
      worktree,
      assertStopped(resume(), "requirements-changed").detail,
      dirs,
    );
    return before;
  };
  const first = invalidate();
  assert.equal(dirs.length, 2);
  fakeGh(f, ISSUE_REPLY);
  assertSucceeded(resume());
  assert.equal(
    (launchRecord(worktree).verification as { session_id: string }).session_id,
    "new",
  );
  assert.deepEqual(launchRecord(worktree).invalidated_verification_dirs, dirs);
  const second = invalidate();
  assert.notEqual(first.history.original.dir, second.history.original.dir);
  assertHistory(dirs[0]!, first);
  assertHistory(dirs[2]!, second);
});

for (const legacy of [true, false]) {
  test(
    "drift reports the directory of " +
      (legacy ? "legacy verification" : "a rejected draft"),
    () => {
      const { f, worktree, start, resume } = setup(
        legacy
          ? {}
          : {
              verify: [
                {
                  files: { "known.test.ts": passing },
                  reply: draft("invalid", "known", [{}]),
                },
              ],
            },
      );
      if (legacy) {
        assertSucceeded(start());
        legacyMatch(f);
      } else assertStopped(start(), "verification-failed");
      const before = launchRecord(worktree).verification as {
        dir: string;
        rejectedDrafts: { dir: string }[];
      };
      fakeGh(f, { ...ISSUE_REPLY, title: "B" });
      archivedVerification(
        worktree,
        assertStopped(resume(), "requirements-changed").detail,
        [legacy ? before.dir : before.rejectedDrafts[0]!.dir],
      );
    },
  );
}

test("direct agreement after scoping preserves the original and corrected verification directories", () => {
  const change = finding("change", "change the limit");
  const { f, start, worktree } = setup({
    implement: [IMPLEMENTED, IMPLEMENTED],
    verify: [
      { reply: draft("v", "", [change]) },
      { reply: draft("v2", "", [change]) },
      { files: { "known.test.ts": passing }, reply: draft("new", "known") },
    ],
    compare: [comparison("c", change), rechecked("c2"), comparison("fresh")],
  });
  assertStopped(start(), "verification-conflict", "scoping");
  const before = launchRecord(worktree).verification as HistoricalVerification;
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  assertSucceeded(startIssue(f));
  assert.deepEqual(launchRecord(worktree).invalidated_verification_dirs, [
    before.history.original.dir,
    before.history.correction!.dir,
  ]);
  assertHistory(before.history.original.dir, before);
});
