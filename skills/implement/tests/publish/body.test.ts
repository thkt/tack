import { fakePublishGh } from "./fixture.ts";
import {
  finalize,
  assertSucceeded,
  verifiedWork,
  CHANGED_BODY,
  fakeGh,
  ISSUE,
  git,
  type Fixture,
  fixture,
  run,
  outputOf,
  assertStopped,
  worktreeOf,
  launchPathOf,
  type Step,
  shaped,
  fakeReviewer,
  implemented,
  FIRST_REQUIRED,
  OPTIONAL_FINDING,
  SECOND_REQUIRED,
  UNQUOTED,
  rewriteReview,
  REJECTED,
  repair,
  rejected,
  judging,
  reviewOut,
  lastReview,
  fakeRounds,
  roundCalls,
  launchFile,
  launchRecord,
  commitChange,
  CLEAN_REVIEWS,
  runLaunch,
  headOf,
  reused,
  useLaunchFixture,
  sha256,
} from "../fixtures/launcher.ts";
import {
  submitBody,
  BRANCH,
  acceptedWithChanges,
  PUBLISHED,
  committed,
  publishedOnce,
  stacked,
  writeBody,
  expectedBody,
  bodyText,
  publicationReply,
} from "../fixtures/publish.ts";
import { assertUnlocked } from "../fixtures/process.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";

useLaunchFixture();

const homeOf = (f: Fixture): string => mkdtempSync(join(f.root, "home-"));

test("body on an accepted and committed worktree preserves the recovery record and HEAD for identical Markdown", () => {
  const f = committed();
  fakeRounds(f, {});
  const before = launchFile(f);
  const head = headOf(f);
  const result = writeBody(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const text = expectedBody({ commit: head });
  const fields = outputOf(result);
  const { next, ...preview } = fields;
  assert.equal((next as { condition: string }).condition, "publication-body");
  assert.deepEqual(
    preview,
    Object.fromEntries([
      ["action", "body"],
      ["ok", true],
      ["issue", ISSUE],
      ["repository", "owner/repo"],
      ["branch", BRANCH],
      ["commit", head],
      ["tree", lastReview(f).tree],
      ["body", text],
      ["body_digest", sha256(text)],
      ["media", []],
      ["launch_file", launchPathOf(f)],
    ]),
  );
  assert.ok(!existsSync(join(dirname(launchPathOf(f)), "pr-body.md")));
  assert.ok(!text.includes("## Findings and responses"));
  assert.deepEqual(roundCalls(f), []);
  assert.equal(launchFile(f), before);
  assert.equal(headOf(f), head);
  assertUnlocked(f);
});

test("body names no local check or CI check name, whatever check and ciChecks the base .dotagents.json sets", () => {
  const f = acceptedWithChanges({ check: ["true"], ciChecks: 1 });
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});

test("body preserves source links and handoff in the submitted Markdown", () => {
  const f = acceptedWithChanges();
  const commit = headOf(f);
  const code = `[Design](https://github.com/owner/repo/blob/${commit}/docs/a%20b.md)\n\n## Next steps\n\n- first step\n- second step`;
  publicationReply(f, () => ({ body: code }));
  assert.equal(bodyText(f), expectedBody({ commit, code }));
});

test("body omits optional findings", () => {
  const f = acceptedWithChanges(null, {
    independent: {
      reply: shaped("ind-1", [
        OPTIONAL_FINDING,
        {
          ...UNQUOTED,
          locations: ["b.ts:3"],
          condition: "c5",
          problem: "p5",
          action: "a5",
        },
      ]),
    },
  });
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});

const CONCERN = { locations: [], condition: "c7", problem: "p7", action: "a7" };

test("body rejects inconsistent optional treatments", () => {
  const f = committed();
  const unrunnable = (reason: string) => ({
    verdict: "unrunnable",
    reason,
    output: "",
  });
  const failed = { verdict: "fails", output: "" };
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    findings: [1, 2, 3, 4, 5].map((n) => ({
      ...UNQUOTED,
      ...CONCERN,
      condition: `c${n}`,
    })),
    treatments: [
      {
        treatment: "scope-unrunnable",
        quote_valid: false,
        current: failed,
        base: failed,
        scope_reason: `git diff failed:\nfatal: bad object\r\n${worktreeOf(f)}/a.ts`,
      },
      {
        treatment: "current-unrunnable",
        quote_valid: false,
        current: unrunnable("not-bun"),
        base: null,
      },
      {
        treatment: "base-unrunnable",
        quote_valid: false,
        current: failed,
        base: unrunnable("install"),
      },
      {
        treatment: "fails-on-both",
        quote_valid: false,
        current: failed,
        base: failed,
      },
      {
        treatment: "proven",
        quote_valid: false,
        current: failed,
        base: { verdict: "passes", output: "" },
      },
    ],
  }));
  assertStopped(writeBody(f), "review-inconsistent");
});

const REPAIRED_JUDGMENTS = {
  "1-independent-1": "fixed",
  "1-independent-3": "withdrawn",
};

function uncommittedAfterReview(): Fixture {
  const f = acceptedWithChanges();
  git(
    worktreeOf(f),
    "reset",
    "-q",
    "--soft",
    String(launchRecord(worktreeOf(f)).base),
  );
  return f;
}

function afterRepair(f: Fixture, roundOne: Record<string, Step> = REJECTED) {
  fakeReviewer(f, roundOne);
  assert.equal(reviewOut(f).verdict, "rejected");
  fakeRounds(f, {
    repair: [
      {
        change: true,
        edit: true,
        reply: { session_id: "s-1", result: "repaired" },
      },
    ],
  });
  assertSucceeded(repair(f));
  fakeReviewer(f, {
    independent: { reply: judging("ind-2", REPAIRED_JUDGMENTS) },
  });
  assert.equal(reviewOut(f).verdict, "accepted");
  assertSucceeded(finalize(f));
  return f;
}
const acceptedAfterRepair = reused(
  (roundOne: Record<string, Step> = REJECTED) =>
    afterRepair(implemented(), roundOne),
);

test("an agreement change during publication discards the reply and keeps the review history", () => {
  const f = acceptedWithChanges();
  const before = launchRecord(worktreeOf(f));
  const request = assertSucceeded(
    run(f, { action: "body", worktree: worktreeOf(f) }),
  );
  fakeGh(f, CHANGED_BODY);
  const id = (request.next as { args: string[] }).args[3];
  assertStopped(
    run(f, {
      action: "body",
      worktree: worktreeOf(f),
      submission: { id, input: JSON.stringify(PUBLISHED) },
    }),
    "requirements-changed",
  );
  assert.deepEqual(launchRecord(worktreeOf(f)), before);
});

test("resume retries only publication after repair, reuses the result and invalidates it on another tree", () => {
  const f = afterRepair(verifiedWork());
  const worktree = worktreeOf(f);
  const before = launchRecord(worktree).reviews as Record<string, unknown>[];
  assert.deepEqual(
    before.map((record) => record.verdict),
    ["rejected", "accepted"],
  );
  assert.deepEqual(
    before.map(
      (record) => (record.independent as Record<string, unknown>).verified,
    ),
    ["ind-1 checked", "ind-2 checked"],
  );
  const resume = () => assertSucceeded(run(f, ["resume", worktree]));
  const request = resume();
  assert.partialDeepStrictEqual(request.evidence, {
    independent: "ind-2 checked",
  });
  assert.ok(!Object.hasOwn(request.evidence as object, "required"));
  fakePublishGh(f);
  assertStopped(submitBody(f, request, {}), "publication-body-required");
  assert.deepEqual(launchRecord(worktree).reviews, before);
  const first = assertSucceeded(writeBody(f));
  assert.deepEqual(resume().next, request.next);
  assert.deepEqual(launchRecord(worktree).reviews, before);
  writeFileSync(join(worktree, "README.md"), "another tree\n");
  commitChange(f);
  fakeRounds(f, CLEAN_REVIEWS);
  assertSucceeded(runLaunch(f));
  assert.equal(resume().body, undefined);
  assertStopped(submitBody(f, request), "confirmation-mismatch");
  assert.notEqual(bodyText(f), first.body);
});

function rewriteLastIndependent(
  f: Fixture,
  change: (review: Record<string, unknown>) => Record<string, unknown>,
) {
  rewriteReview(f, -1, (record) => ({
    ...record,
    independent: change(record.independent as Record<string, unknown>),
  }));
}

test("resolved findings stay local and altered judgment reasons block a saved body", () => {
  const f = acceptedAfterRepair();
  const expected = expectedBody({ commit: headOf(f) });
  assert.equal(bodyText(f), expected);
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: (independent.previous as Record<string, unknown>[]).map(
      (item) => ({ ...item, reason: "private clarification" }),
    ),
  }));
  assertStopped(run(f, ["resume", worktreeOf(f)]), "review-inconsistent");
});

test("a contradictory open judgment blocks even a saved body", () => {
  const f = acceptedAfterRepair();
  assertSucceeded(writeBody(f));
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: [
      ...(independent.previous as unknown[]),
      { key: "1-independent-1", state: "open", reason: "later duplicate" },
    ],
  }));
  assertStopped(writeBody(f), "review-inconsistent");
});

test("body stops when the independent judgments for previous required findings are missing", () => {
  const f = acceptedAfterRepair();
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: [],
  }));
  assertStopped(writeBody(f), "review-inconsistent");
});

test("body leaves out an optional finding that only an earlier round reported", () => {
  const f = acceptedAfterRepair({
    ...REJECTED,
    independent: {
      reply: shaped("ind-1", [
        FIRST_REQUIRED,
        OPTIONAL_FINDING,
        SECOND_REQUIRED,
        {
          ...UNQUOTED,
          locations: [],
          condition: "c6",
          problem: "p6",
          action: "a6",
        },
      ]),
    },
  });
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});

function assertPublicCode(
  f: Fixture,
  HOME: string,
  code: string,
  expected: string,
) {
  if (code !== expected) {
    publicationReply(f, () => ({ body: code }));
    const out = assertStopped(
      writeBody(f, worktreeOf(f), { HOME }),
      "publication-body-required",
    );
    assert.match(String(out.detail), /local paths/);
    assert.equal(launchRecord(worktreeOf(f)).publication_digest, undefined);
  }
  publicationReply(f, () => ({ body: expected }));
  assert.equal(
    bodyText(f, { HOME }),
    expectedBody({ commit: headOf(f), code: expected }),
  );
}

const omitted = "(internal path omitted)";
test("body rejects local paths at boundaries and preserves URLs and similar prefixes", () => {
  const f = acceptedWithChanges();
  const repo = f.repo;
  const tree = worktreeOf(f);
  const home = homeOf(f);
  const cases = [
    [
      `${tree}/a.ts:1 ${repo}/README.md file:///tmp/x ~/notes.md C:\\dir\\x ${repo}-other/x a~/b xC:\\dir\\x`,
      `${omitted} ${omitted} ${omitted} ${omitted} ${omitted} ${repo}-other/x a~/b xC:\\dir\\x`,
    ],
    [
      `PATH=/usr/bin:${tree}/bin cwd:${repo}/a.ts file:${tree}/a.ts file://${tree}/a.ts vscode://file${tree}/a.ts`,
      `PATH=/usr/bin:${omitted} cwd:${omitted} file:${omitted} file://${omitted} vscode://file${omitted}`,
    ],
    [
      `${home}/.claude/skills/x.md see:${home}/.bun/cache ${home}-other/x app${home}/layout.tsx https://example.com${home}/x`,
      `${omitted} see:${omitted} ${home}-other/x app${home}/layout.tsx https://example.com${home}/x`,
    ],
    [`https://example.com/${home}/x`],
    ["PATH=a:~/bin cwd:C:\\dir"],
    [`${repo}.bak/x`],
    [`${repo}2/x`],
  ];
  assertPublicCode(
    f,
    home,
    cases.map(([code]) => code).join("\n"),
    cases.map(([code, expected = code]) => expected).join("\n"),
  );
});

test("body keeps absolute paths when HOME is root", () => {
  assertPublicCode(
    acceptedWithChanges(),
    "/",
    "see /etc/hosts",
    "see /etc/hosts",
  );
});

test("body rejects HOME with a trailing slash", () => {
  const f = acceptedWithChanges();
  const home = homeOf(f);
  assertPublicCode(f, `${home}/`, `${home}/.claude/skills/x.md`, omitted);
});

test("publication rejects unquoted references in Markdown and source notes and preserves intentional code, URLs and email", () => {
  const f = acceptedWithChanges();
  const worktree = worktreeOf(f);
  const request = assertSucceeded(run(f, { action: "body", worktree }));
  const id = (request.next as { args: string[] }).args[3];
  const safe =
    "Notify `@someone` about `#7` and `thkt/tack#83`, see https://www.npmjs.com/package/@types/node and user@example.com.";
  const submit = (text: string, reason: string) =>
    run(f, {
      action: "body",
      worktree,
      submission: {
        id,
        input: JSON.stringify({ body: text + "\n\n- Source: " + reason }),
      },
    });
  for (const token of ["@someone", "#7", "thkt/tack#83", "GH-1", "bad\0text"]) {
    for (const [text, reason] of [
      [token, safe],
      [safe, token],
    ]) {
      const out = assertStopped(
        submit(text, reason),
        "publication-body-required",
      );
      assert.match(String(out.detail), /code spans/);
      assert.equal(launchRecord(worktree).publication_digest, undefined);
    }
  }
  const { body } = assertSucceeded(submit(safe, safe));
  assert.equal(
    body,
    expectedBody({
      commit: headOf(f),
      code: safe + "\n\n- Source: " + safe,
    }),
  );
});

test("body writes the NUL escape of a review text as the caret notation GitHub stores, and leaves no NUL escape", () => {
  const f = acceptedWithChanges();
  publicationReply(f, (independent) => ({
    ...independent,
    body: "keeps \\u0000list as is",
  }));
  const text = bodyText(f);
  assert.ok(text.includes("keeps \\^@list as is"), text);
  assert.ok(!text.includes("\\u0000"), text);
});

test("body stops with the reason and detail publishable gives when the worktree is not prepared, not accepted, or not done, and returns no body", () => {
  const cases: [string, () => Fixture, string | null][] = [
    ["not-prepared", fixture, null],
    ["not-accepted", rejected, "worktree"],
    ["not-done", uncommittedAfterReview, "worktree"],
  ];
  for (const [reason, arrange, at] of cases) {
    const f = arrange();
    const worktree = at === null ? f.repo : worktreeOf(f);
    const expected = assertStopped(
      run(f, { action: "publishable", worktree }),
      reason,
    );
    const out = assertStopped(writeBody(f, worktree), reason);
    assert.equal(out.action, "body", reason);
    assert.equal(out.detail, expected.detail, reason);
    assert.ok(!("body" in out), reason);
  }
});

test("a missing or malformed submission offers a retry without a publishable body", () => {
  const changes = [
    ["missing body", () => ({})],
    ["blank body", () => ({ body: " " })],
  ] as const;
  for (const [label, change] of changes) {
    const f = committed();
    publicationReply(f, change);
    const out = assertStopped(writeBody(f), "publication-body-required");
    assert.deepEqual((out.next as { args: string[] }).args, [
      "resume",
      worktreeOf(f),
    ]);
    assert.equal(out.action, "body", label);
    assert.ok(!("body" in out), label);
  }
});

test("body called twice returns the current review without overwriting an existing file", () => {
  const f = committed();
  const draft = join(dirname(launchPathOf(f)), "pr-body.md");
  writeFileSync(draft, "local draft");
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
  publicationReply(f, (independent) => ({
    ...independent,
    body: "- a later step",
  }));
  assert.equal(
    bodyText(f),
    expectedBody({ commit: headOf(f), code: "- a later step" }),
  );
  assert.equal(readFileSync(draft, "utf8"), "local draft");
});

test("body succeeds on the published commit and on a commit stacked on it, with the HEAD of each as the target commit", () => {
  const once = publishedOnce();
  assert.equal(bodyText(once), expectedBody({ commit: headOf(once) }));
  const { f, published: first } = stacked();
  assert.notEqual(headOf(f), first);
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});
