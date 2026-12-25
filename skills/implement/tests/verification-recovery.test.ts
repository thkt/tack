/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { pendingVerification } from "../scripts/verification.ts";
import {
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeGh,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  run,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";
import {
  rechecked,
  verified,
  finding,
  draft,
  comparison,
  resolved,
  summary,
} from "./_verification-replies.ts";
import { completedVerification, setup, passing } from "./_verification.ts";

useLaunchFixture();

for (const kind of ["question", "coverage"]) {
  for (const newline of ["", "\n"]) {
    test(
      "comparator addition preserves bytes " + kind + JSON.stringify(newline),
      () => {
        const original = passing + newline;
        const added = original + '\ntest("resolved",()=>{});';
        const { start, read } = setup({
          verify: [
            { files: { "known.test.ts": original }, reply: verified },
            { files: { "known.test.ts": added }, reply: draft("v2", "both") },
          ],
          compare: [
            comparison("c", finding(kind, "ten", ["known.test.ts"])),
            rechecked("c2"),
          ],
        });
        assertSucceeded(start());
        assert.equal(read("known.test.ts"), added);
      },
    );
  }
}

for (const kind of ["question", "technical", "coverage"]) {
  test("rejected correction preserves evidence for " + kind, () => {
    const question = finding("question", "new save versus reject");
    const missing = finding("technical", "new missing map");
    const { start, resume, worktree } = setup({
      verify: [
        { files: { "known.test.ts": passing }, reply: verified },
        {
          files: { "known.test.ts": passing.replace("check", "replacement") },
          reply: draft("v2", "new evidence", [question, missing]),
        },
      ],
      compare: [comparison("c", finding(kind, "ten", ["known.test.ts"]))],
    });
    for (const attempt of [start, resume]) {
      const stop = assertStopped(attempt(), "verification-conflict", "ask");
      for (const value of [
        question.example,
        missing.example,
        "Invalid correction scope",
      ])
        assert.ok(String(stop.detail).includes(value));
    }
    assert.partialDeepStrictEqual(launchRecord(worktree).verification, {
      history: { rejected: { expected: "new evidence" } },
    });
    assert.equal(existsSync(join(worktree, "known.test.ts")), false);
  });
}

for (const during of ["comparison", "implementation"]) {
  test(
    "observed drift invalidates A before agreement on B during " + during,
    () => {
      const issue = { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" };
      const { f, start, resume, read, roles } = setup({
        verify: [
          { files: { "old.test.ts": "old" }, reply: verified },
          {
            files: { "new.test.ts": sampleTest("new") },
            reply: draft("v2", "fresh"),
          },
        ],
        compare: [
          { ...comparison("c"), ...(during === "comparison" ? { issue } : {}) },
          comparison("c2"),
        ],
        implement: [
          { ...IMPLEMENTED, ...(during === "implementation" ? { issue } : {}) },
          IMPLEMENTED,
        ],
      });
      assertStopped(start(), "requirements-changed");
      fakeGh(f, ISSUE_REPLY);
      assertSucceeded(resume());
      assert.equal(read("new.test.ts"), sampleTest("new"));
      assert.equal(roles().filter((role) => role === "compare").length, 2);
    },
  );
}

for (const replace of [false, true]) {
  test(
    "initial question preserves an unterminated assertion, replace=" + replace,
    () => {
      const original =
        'import test from "node:test"; import assert from "node:assert/strict"; test("one",()=>assert.equal(1,1));';
      const changed =
        (replace ? original.replace("1,1", "2,2") : original) +
        '\ntest("two",()=>assert.equal(2,2));';
      const { start, read } = setup({
        verify: [
          {
            files: { "known.test.ts": original },
            reply: draft("v", "known", [finding("question", "two")]),
          },
          { files: { "known.test.ts": changed }, reply: draft("v2", "both") },
        ],
        compare: [comparison("c"), resolved("c2", "two", "both checked")],
      });
      if (replace) assertStopped(start(), "verification-conflict");
      else {
        assertSucceeded(start());
        assert.equal(read("known.test.ts"), changed);
      }
    },
  );
}

for (const phase of [
  "comparison",
  "recheck",
  "edited recheck",
  "invalid case names",
]) {
  test("invalid response keeps independent evidence during " + phase, () => {
    const issues = [
      finding("question", "V1 save or reject"),
      finding("technical", "V7 mapping absent"),
    ];
    const edited = phase === "edited recheck";
    const invalid = (session_id: string) => ({
      files: edited ? { "known.test.ts": "unauthorized" } : {},
      reply: {
        session_id,
        result: JSON.stringify({
          reason: edited ? "undecided under clause seven" : "",
          findings: issues,
        }),
      },
    });
    const first = phase === "comparison";
    const correction =
      phase === "invalid case names"
        ? {
            session_id: "v2",
            result: JSON.stringify({
              expected: "updated",
              findings: issues,
              correctedCases: { "known.test.ts": "wrong" },
            }),
          }
        : draft("v2", "updated");
    const { start, resume, worktree } = setup({
      verify: [
        { files: { "known.test.ts": passing }, reply: verified },
        { reply: correction },
      ],
      compare: first
        ? [invalid("c"), invalid("other")]
        : [comparison("c", summary), invalid("c2")],
    });
    for (const attempt of [start, resume]) {
      const stop = assertStopped(attempt(), "verification-conflict", "ask");
      for (const issue of issues)
        assert.ok(String(stop.detail).includes(issue.example));
      if (edited)
        assert.match(String(stop.detail), /undecided under clause seven/);
      assert.match(
        String(stop.detail),
        /Invalid comparison|Invalid corrected case names/,
      );
    }
    const record = launchRecord(worktree).verification;
    const rejected = {
      findings: issues.map(({ kind, example }) => ({ kind, example })),
    };
    assert.partialDeepStrictEqual(record, {
      history: first
        ? { original: { rejectedComparisons: [rejected, rejected] } }
        : { failure: { rejected } },
    });
    assert.equal(existsSync(join(worktree, "known.test.ts")), false);
  });
}

const reviewed = completedVerification({});

for (const field of ["seal", "issue_digest"]) {
  test("completed review cannot reuse invalid verification " + field, () => {
    const f = reviewed();
    assert.equal(pendingVerification(launchRecord(worktreeOf(f))), false);
    rewriteLaunch(f, (stored) => ({
      ...stored,
      verification: { ...(stored.verification as object), [field]: "stale" },
    }));
    assertStopped(run(f, ["resume", worktreeOf(f)]), "verification-failed");
  });
}

test("return after completed review requires a new comparison and review", () => {
  const { start, resume, f, worktree } = setup({
    verify: [0, 1].map((n) => ({
      files: { "known.test.ts": passing },
      reply: draft("v" + n, "known"),
    })),
    compare: [comparison("c"), comparison("new")],
    reread: [{ ...IMPLEMENTED, change: false }],
    self: [...CLEAN_REVIEWS.self, ...CLEAN_REVIEWS.self],
    independent: [...CLEAN_REVIEWS.independent, ...CLEAN_REVIEWS.independent],
  });
  assertSucceeded(start());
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

test("a later clean comparison must address the rejected comparison's unresolved evidence", () => {
  const issue = finding("question", "unresolved input seven");
  const { start, resume, roles, f } = setup({
    verify: [
      { files: { "known.test.ts": passing }, reply: verified },
      { exit: 1 },
    ],
    compare: [
      {
        reply: {
          session_id: "bad",
          result: JSON.stringify({ findings: [issue] }),
        },
      },
      comparison("clean"),
    ],
  });
  assertStopped(start(), "verification-conflict");
  const stop = assertStopped(resume(), "verification-technical", "resume");
  assert.ok(String(stop.detail).includes(issue.example));
  assert.ok(
    readFileSync(join(f.logs, "compare-1-stdin"), "utf8").includes(
      issue.example,
    ),
  );
  assert.ok(
    !roles().some((role) => ["self", "independent", "continue"].includes(role)),
  );
});
