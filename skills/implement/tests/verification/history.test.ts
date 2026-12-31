import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../../scripts/launch/state.ts";
import {
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  REAGREEMENT,
  fakeGh,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  roundCalls,
  review,
  run,
  useLaunchFixture,
  startIssue,
  worktreeOf,
} from "../fixtures/launcher.ts";
import { finding, draft } from "./fixtures/replies.ts";
import { completedVerification, setup, passing } from "./fixtures/setup.ts";

useLaunchFixture();

for (const point of ["before review", "after review", "completion"]) {
  test(
    "A to B to A at " + point + " invalidates verification, reread and review",
    () => {
      const issue = { ...ISSUE_REPLY, title: "changed title" };
      const clean = CLEAN_REVIEWS.self[0]!;
      const { f, worktree, start, resume } = setup({
        ...REAGREEMENT,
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
        point === "completion" ? resume() : review(f),
        "requirements-changed",
      );
      const invalidated = launchRecord(worktree);
      assert.equal(invalidated.agreement_generation, 1);
      fakeGh(f, ISSUE_REPLY);
      assertSucceeded(resume());
      const latest = launchRecord(worktree);
      assert.equal(
        (
          latest.verification as {
            history: { original: { session_id: string } };
          }
        ).history.original.session_id,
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

test("a refused draft restores the test and its fixture without restoring product changes", () => {
  const pending = finding("question", "ten included or excluded");
  const helper = "pkg/tests/fixtures/value.ts";
  const source =
    'import {value} from "./pkg/tests/fixtures/value";import {test,expect} from "bun:test";test("value",()=>expect(value).toBe(7));';
  const { start, resume, f, read, roles, worktree } = setup(
    {
      verify: [
        {
          files: {
            "known.test.ts": source,
            [helper]: "export const value = 7;",
            "product.ts": "excluded",
          },
          reply: draft("bad", "known", [pending, {}]),
        },
        { reply: draft("new", "known") },
      ],
    },
    false,
    ISSUE_REPLY.body,
    { "pkg/tests/fixtures/other.ts": "export {};", "product.ts": "original" },
  );
  assertStopped(start(), "verification-conflict");
  assertSucceeded(resume());
  assert.equal(read("known.test.ts"), source);
  assert.equal(read(helper), "export const value = 7;");
  assert.equal(read("product.ts"), "original");
  const { files } = launchRecord(worktree).integration as {
    files: { path: string }[];
  };
  assert.deepEqual(
    files.map((file) => file.path),
    ["known.test.ts"],
  );
  assert.ok(
    readFileSync(join(f.logs, "verify-1-stdin"), "utf8").includes(
      pending.example,
    ),
  );
  assert.equal(roles().filter((r) => r === "verify").length, 2);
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
  });
  assertStopped(start(), "verification-failed");
  assert.match(
    String(assertStopped(resume(), "verification-failed").detail),
    /restored tests/,
  );
  assert.deepEqual(roles(), ["verify", "verify"]);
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
  history: { original: { dir: string } };
  seal: string;
};

const assertHistory = (worktree: string, before: HistoricalVerification) => {
  const archived = launchRecord(worktree).invalidated_work as {
    verification?: HistoricalVerification;
  }[];
  const record = archived.find(
    (item) => item.verification?.seal === before.seal,
  );
  assert.deepEqual(record?.verification, before);
};

const reviewed = completedVerification(REAGREEMENT);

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
    (record.verification as { history: { original: { session_id: string } } })
      .history.original.session_id,
    "v1",
  );
});

for (const action of ["publish", "published"] as const) {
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
      assertStopped(run(f, { action: "verify", worktree }), "not-published");
      assert.deepEqual(readFileSync(path), bytes);
      const before = launchRecord(worktree)
        .verification as HistoricalVerification;
      const stop = assertStopped(
        run(f, { action, worktree, submission: { id: "unused", input: "" } }),
        "requirements-changed",
      );
      archivedVerification(worktree, stop.detail, [
        before.history.original.dir,
      ]);
      assertHistory(worktree, before);
      assert.equal(launchRecord(worktree).agreement_generation, 1);
      rewriteLaunch(f, (stored) => ({ ...stored, no_publish: true }));
      fakeGh(f, ISSUE_REPLY);
      assertSucceeded(run(f, ["resume", worktree]));
      const record = launchRecord(worktree);
      assert.deepEqual(record.invalidated_verification_dirs, [
        before.history.original.dir,
      ]);
      assert.equal(
        (
          record.verification as {
            history: { original: { session_id: string } };
          }
        ).history.original.session_id,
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

test("drift preserves the frozen conflict through implementation and a second invalidation", () => {
  const question = finding("question", "accept or reject input 7");
  const { f, start, resume, worktree } = setup({
    implement: [IMPLEMENTED, IMPLEMENTED],
    verify: [
      { reply: draft("v", "", [question]) },

      { files: { "known.test.ts": passing }, reply: draft("new", "known") },
    ],
  });
  assertStopped(start(), "verification-conflict");
  const dirs: string[] = [];
  const invalidate = () => {
    const before = launchRecord(worktree)
      .verification as HistoricalVerification;
    dirs.push(before.history.original.dir);
    fakeGh(f, { ...ISSUE_REPLY, title: "B" });
    archivedVerification(
      worktree,
      assertStopped(resume(), "requirements-changed").detail,
      dirs,
    );
    return before;
  };
  const first = invalidate();
  assert.equal(dirs.length, 1);
  fakeGh(f, ISSUE_REPLY);
  assertSucceeded(resume());
  assert.equal(
    (
      launchRecord(worktree).verification as {
        history: { original: { session_id: string } };
      }
    ).history.original.session_id,
    "new",
  );
  assert.deepEqual(launchRecord(worktree).invalidated_verification_dirs, dirs);
  const second = invalidate();
  assert.notEqual(first.history.original.dir, second.history.original.dir);
  assertHistory(worktree, first);
  assertHistory(worktree, second);
});

test("drift reports the directory of a rejected draft", () => {
  const { f, worktree, start, resume } = setup({
    verify: [
      {
        files: { "known.test.ts": passing },
        reply: draft("invalid", "known", [{}]),
      },
    ],
  });
  assertStopped(start(), "verification-failed");
  const before = launchRecord(worktree).verification as {
    rejectedDrafts: { dir: string }[];
  };
  fakeGh(f, { ...ISSUE_REPLY, title: "B" });
  archivedVerification(
    worktree,
    assertStopped(resume(), "requirements-changed").detail,
    [before.rejectedDrafts[0].dir],
  );
});

test("direct agreement after scoping preserves the original verification directory", () => {
  const change = finding("change", "change the limit");
  const { f, start, worktree } = setup({
    implement: [IMPLEMENTED, IMPLEMENTED],
    verify: [
      { reply: draft("v", "", [change]) },

      { files: { "known.test.ts": passing }, reply: draft("new", "known") },
    ],
  });
  assertStopped(start(), "verification-conflict", "scoping");
  const before = launchRecord(worktree).verification as HistoricalVerification;
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  assertSucceeded(startIssue(f));
  assert.deepEqual(launchRecord(worktree).invalidated_verification_dirs, [
    before.history.original.dir,
  ]);
  assertHistory(worktree, before);
});
