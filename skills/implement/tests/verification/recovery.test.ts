import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { pendingVerification } from "../../scripts/verification/verify.ts";
import {
  sampleTest,
  assertStopped,
  assertSucceeded,
  fakeGh,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  run,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";
import {
  rechecked,
  verified,
  finding,
  draft,
  comparison,
  resolved,
  summary,
} from "./_replies.ts";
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
            {
              reply: draft("v2", "both", [], {
                "known.test.ts": { append: added.slice(original.length) },
              }),
            },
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
      history: {
        failure: { rejected: { response: { expected: "new evidence" } } },
      },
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

const assertion =
  'import test from "node:test"; import assert from "node:assert/strict"; test("one",()=>assert.equal(Math.abs(-1),1));';
for (const [input, original, modified, addition] of [
  [
    "two",
    assertion,
    assertion.replace("-1),1", "-2),2"),
    '\ntest("two",()=>assert.equal(Math.abs(-2),2));',
  ],
  ["ten", passing + "\n", "", 'test("resolved",()=>{});\n'],
] as const) {
  for (const replace of [false, true]) {
    test(
      "resolving an initial question must preserve the original case: " +
        input +
        ", replace=" +
        replace,
      () => {
        const changed = (replace ? modified : original) + addition;
        const { start, read } = setup({
          verify: [
            {
              files: { "known.test.ts": original },
              reply: draft("v", "known", [finding("question", input)]),
            },
            {
              files: replace ? { "known.test.ts": changed } : undefined,
              reply: draft("v2", "both", [], {
                "known.test.ts": { append: addition },
              }),
            },
          ],
          compare: [comparison("c"), resolved("c2", input, "both checked")],
        });
        if (replace) {
          const stop = assertStopped(start(), "verification-conflict");
          assert.match(String(stop.detail), /Invalid correction scope/);
        } else {
          assertSucceeded(start());
          assert.equal(read("known.test.ts"), changed);
        }
      },
    );
  }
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
