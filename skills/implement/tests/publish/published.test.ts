import {
  verifiedCommit,
  publicationStop,
  assertPublication,
  BRANCH,
  committed,
  PR_URL,
  mismatchDetail,
  builtBodyAt,
  matchingPull,
  withPulls,
  unrecordedPull,
  published,
  PULL_UNREADABLE_DETAIL,
  publishedOnce,
  publicationOf,
  stacked,
  pullWithHead,
  writeBody,
  expectedBody,
  bodyText,
  publicationReply,
} from "../fixtures/publish.ts";
import {
  git,
  run,
  type Fixture,
  assertSucceeded,
  assertStopped,
  worktreeOf,
  launchRecord,
  rewriteLaunch,
  lastReview,
  fakeRounds,
  roundCalls,
  headOf,
  sha256,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import { assertUnlocked } from "../fixtures/process.ts";
import assert from "node:assert/strict";
import test from "node:test";

useLaunchFixture();

const firstPull = (f: Fixture, extra: Record<string, unknown> = {}) =>
  matchingPull(f, { body: expectedBody({ commit: headOf(f) }), ...extra });

const forkPull = (f: Fixture): Record<string, unknown> =>
  firstPull(f, {
    number: 10,
    html_url: "https://github.com/owner/repo/pull/10",
    head: { ref: BRANCH, sha: headOf(f), repo: { full_name: "fork/repo" } },
  });

const noPrDetail = `No open pull request of owner/repo uses the branch ${BRANCH}.`;

const assertPublishedStops = publicationStop("published");

test("recovery records the matching open PR and returns its CI target without running a worker or moving HEAD", () => {
  const f = unrecordedPull();
  const worktree = worktreeOf(f);
  fakeRounds(f, {});
  const before = launchRecord(worktree);
  const head = git(worktree, "rev-parse", "HEAD");
  const digest = sha256(String(builtBodyAt(f, head)));
  const out = assertSucceeded(published(f));
  const at = String(out.at);
  assert.equal(new Date(at).toISOString(), at);
  assertPublication(f, out, "published", head, before.base, {
    number: 9,
    url: PR_URL,
    body_digest: digest,
    at,
  });
  assertUnlocked(f);
  const after = launchRecord(worktree);
  assert.deepEqual(Object.keys(after), [...Object.keys(before), "publication"]);
  const { agreement_key } = publicationOf(f);
  assert.match(String(agreement_key), /^[a-f0-9]{64}$/);
  const record = {
    number: 9,
    commit: head,
    agreement_key,
    actor: "launch-test",
    body_digest: digest,
    at,
  };
  assert.deepEqual(after, { ...before, publication: record });
  assert.deepEqual(roundCalls(f), []);
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
});

test("recovering the same delivery twice keeps one publication", () => {
  const f = unrecordedPull();
  assertSucceeded(published(f));
  const first = publicationOf(f);
  const again = assertSucceeded(published(f));
  assert.deepEqual(publicationOf(f), first);
  assert.equal(first.at, again.at);
});

test("recovery refuses to discard a malformed publication", () => {
  const f = unrecordedPull();
  rewriteLaunch(f, (stored) => ({ ...stored, publication: "invalid" }));
  const before = launchRecord(worktreeOf(f));
  assertStopped(published(f), "publications-unreadable");
  assert.deepEqual(launchRecord(worktreeOf(f)), before);
});

test("published stops with no-pr when no open pull request of the repository uses the branch", () => {
  const arrangements: ((f: Fixture) => unknown[])[] = [
    () => [],
    (f) => [forkPull(f)],
    (f) => [
      firstPull(f, {
        head: {
          ref: "feat/1-other-branch",
          sha: headOf(f),
          repo: { full_name: "owner/repo" },
        },
      }),
    ],
  ];
  const f = committed();
  for (const pullsOf of arrangements) {
    withPulls(f, pullsOf(f));
    const out = assertPublishedStops(f, "no-pr", "resume");
    assert.equal(out.detail, noPrDetail);
  }
});

test("published stops with several-prs naming the selected html_urls in list order, with unknown for one that is not a string", () => {
  const second = "https://github.com/owner/repo/pull/11";
  const f = committed();
  withPulls(f, [
    firstPull(f),
    forkPull(f),
    firstPull(f, { number: 11, html_url: second }),
  ]);
  assert.equal(
    assertPublishedStops(f, "several-prs").detail,
    `2 open pull requests of owner/repo use the branch ${BRANCH}: ${PR_URL}, ${second}.`,
  );
  withPulls(f, [
    firstPull(f),
    firstPull(f, { number: 11, html_url: undefined }),
  ]);
  assert.equal(
    assertPublishedStops(f, "several-prs").detail,
    `2 open pull requests of owner/repo use the branch ${BRANCH}: ${PR_URL}, unknown.`,
  );
});

test("published stops with pulls-unreadable when the one selected pull request lacks a positive safe integer number or a non-empty html_url", () => {
  const changes: Record<string, unknown>[] = [
    { number: undefined },
    { number: 0 },
    { number: Number.MAX_SAFE_INTEGER + 1 },
    { html_url: "" },
    { html_url: "  " },
  ];
  const f = committed();
  for (const change of changes) {
    withPulls(f, [firstPull(f, change)]);
    assert.equal(
      assertPublishedStops(f, "pulls-unreadable").detail,
      PULL_UNREADABLE_DETAIL,
      JSON.stringify(change),
    );
  }
});

test("published stops with pr-mismatch naming only the one field that differs", () => {
  const cases: [string, Record<string, unknown>][] = [
    ["state", { state: "closed" }],
    ["draft", { draft: true }],
    ["draft", { draft: undefined }],
    ["author", { user: { login: "someone-else" } }],
    [
      "head",
      {
        head: {
          ref: BRANCH,
          sha: "0".repeat(40),
          repo: { full_name: "owner/repo" },
        },
      },
    ],
    ["base", { base: { ref: "develop", repo: { full_name: "owner/repo" } } }],
    ["base", { base: { ref: "main", repo: { full_name: "other/repo" } } }],
  ];
  const f = committed();
  for (const [name, change] of cases) {
    withPulls(f, [firstPull(f, change)]);
    assert.equal(
      assertPublishedStops(f, "pr-mismatch").detail,
      mismatchDetail(name),
      JSON.stringify(change),
    );
  }
});

test("published names every differing field as draft, author, head, base in that order", () => {
  const f = committed();
  withPulls(f, [
    firstPull(f, {
      draft: true,
      user: { login: "someone-else" },
      head: {
        ref: BRANCH,
        sha: "0".repeat(40),
        repo: { full_name: "owner/repo" },
      },
      base: { ref: "develop", repo: { full_name: "owner/repo" } },
    }),
  ]);
  assert.equal(
    assertPublishedStops(f, "pr-mismatch").detail,
    mismatchDetail("draft, author, head, base"),
  );
});

const notPushedDetail = (published: string, head: string): string =>
  `The pull request ${PR_URL} still has the published commit ${published} as its head. Reviewed commit: ${head}.`;

test("published on a pushed stacked commit replaces the publication with HEAD", () => {
  const { f } = stacked();
  const first = publicationOf(f);
  const head = headOf(f);
  withPulls(f, [matchingPull(f)]);
  assert.equal(assertSucceeded(published(f)).commit, head);
  assert.notEqual(first.commit, head);
  assert.equal(publicationOf(f).commit, head);
});

test("published on a stacked commit stops with not-pushed and keeps launch.json when the pull request head is still the published commit, even when the pull request is a draft", () => {
  const { f, published } = stacked();
  const head = headOf(f);
  for (const extra of [{}, { draft: true }]) {
    withPulls(f, [pullWithHead(f, published, extra)]);
    assert.equal(
      assertPublishedStops(f, "not-pushed").detail,
      notPushedDetail(published, head),
      JSON.stringify(extra),
    );
  }
});

test("published with a recorded publication stops if the recorded PR cannot be read", () => {
  const f = publishedOnce();
  withPulls(f, []);
  assert.equal(
    assertPublishedStops(f, "pulls-unreadable").detail,
    `Cannot read ${PR_URL}.`,
  );
});

test("published with a recorded publication stops with pr-mismatch naming number when the pull request number differs from the record", () => {
  const f = publishedOnce();
  withPulls(f, [matchingPull(f, { number: 12 })]);
  assert.equal(
    assertPublishedStops(f, "pr-mismatch").detail,
    mismatchDetail("number"),
  );
});

test("a check that passed after review recovers only the exact original body and digest", () => {
  const f = committed();
  rewriteLaunch(f, (stored) => ({
    ...stored,
    checks: [
      {
        tree: lastReview(f).tree,
        outcome: "passed",
        exit_code: 0,
        isolated: true,
      },
    ],
  }));
  const text =
    expectedBody({ commit: headOf(f) }) +
    "\nlaunch.ts: `check:feedback` passed for the reviewed tree (exit code 0).\n";
  assert.equal(bodyText(f), text);
  withPulls(f, [matchingPull(f, { body: text + "changed" })]);
  assert.equal(
    assertPublishedStops(f, "pr-mismatch").detail,
    mismatchDetail("body"),
  );
  withPulls(f, [matchingPull(f, { body: text })]);
  assert.equal(assertSucceeded(published(f)).body_digest, sha256(text));
  assert.equal(publicationOf(f).body_digest, sha256(text));
});

test("published succeeds when the pull request body equals the body launch.ts body writes, and records its SHA-256 as body_digest in launch.json and on stdout", () => {
  const f = committed();
  const text = expectedBody({ commit: headOf(f) });
  withPulls(f, [matchingPull(f, { body: text })]);
  assert.equal(assertSucceeded(published(f)).body_digest, sha256(text));
  assert.equal(publicationOf(f).body_digest, sha256(text));
});

test("published stops with pr-mismatch naming body and keeps launch.json when the pull request body has one more character, lacks the last newline, is null, or is absent", () => {
  const f = committed();
  const text = expectedBody({ commit: headOf(f) });
  const bodies: [string, Record<string, unknown>][] = [
    ["one more character", { body: `${text}x` }],
    ["no last newline", { body: text.slice(0, -1) }],
    ["null", { body: null }],
    ["absent", { body: undefined }],
  ];
  for (const [label, change] of bodies) {
    withPulls(f, [matchingPull(f, change)]);
    assert.equal(
      assertPublishedStops(f, "pr-mismatch").detail,
      mismatchDetail("body"),
      label,
    );
  }
});

test("published names every differing field as draft, author, head, base, body, with number first when a publication is recorded", () => {
  const everything = {
    draft: true,
    user: { login: "someone-else" },
    head: {
      ref: BRANCH,
      sha: "0".repeat(40),
      repo: { full_name: "owner/repo" },
    },
    base: { ref: "develop", repo: { full_name: "other/repo" } },
    body: "another body\n",
  };
  const f = committed();
  withPulls(f, [matchingPull(f, everything)]);
  assert.equal(
    assertPublishedStops(f, "pr-mismatch").detail,
    mismatchDetail("draft, author, head, base, body"),
  );
  const once = publishedOnce();
  withPulls(once, [matchingPull(once, { ...everything, number: 12 })]);
  assert.equal(
    assertPublishedStops(once, "pr-mismatch").detail,
    mismatchDetail("number, draft, author, head, base, body"),
  );
});

test("published rejects a rewritten PR body after recording the reviewed body", () => {
  const f = committed();
  const text = bodyText(f);
  const rewritten = "a body someone rewrote\n";
  withPulls(f, [matchingPull(f, { body: text })]);
  const result = published(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  withPulls(f, [matchingPull(f, { body: rewritten })]);
  assert.equal(
    assertPublishedStops(f, "pr-mismatch").detail,
    mismatchDetail("body"),
  );
});

test("published stops with the reason and detail body gives when it cannot build the body, even when another field differs, and keeps launch.json", () => {
  const f = committed();
  withPulls(f, [matchingPull(f, { draft: true })]);
  publicationReply(f, ({ body: _, ...rest }) => rest);
  const out = assertPublishedStops(f, "publication-body-required");
  assert.match(String(out.detail), /publication/);
  assertStopped(writeBody(f), "publication-body-required");
});

test("published on a stacked commit stops with not-pushed before it builds the body", () => {
  const { f, published: first } = stacked();
  withPulls(f, [pullWithHead(f, first)]);
  publicationReply(f, ({ body: _, ...rest }) => rest);
  assert.equal(
    assertPublishedStops(f, "not-pushed").detail,
    notPushedDetail(first, headOf(f)),
  );
});

test("published on a pushed stacked commit compares the pull request body with the body built from the new commit, and records a body_digest that differs from the first", () => {
  const { f } = stacked();
  const first = publicationOf(f);
  const text = expectedBody({ commit: headOf(f) });
  assert.equal(bodyText(f), text);
  withPulls(f, [matchingPull(f, { body: text })]);
  const result = published(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const second = publicationOf(f);
  assert.equal(second.body_digest, sha256(text));
  assert.notEqual(second.body_digest, first.body_digest);
});

test("resume recognizes an existing PR on the saved branch with a title suffix", () => {
  const f = verifiedCommit();
  const worktree = worktreeOf(f);
  const branch = BRANCH + "-publish-gate-ts";
  git(worktree, "branch", "-m", branch);
  rewriteLaunch(f, (stored) => ({ ...stored, branch }));
  withPulls(f, [
    matchingPull(f, {
      head: { ref: branch, sha: headOf(f), repo: { full_name: "owner/repo" } },
    }),
  ]);
  const result = assertSucceeded(
    run(f, ["resume", worktree, "--recover", "published"]),
  );
  assert.equal(result.branch, branch);
  assert.equal(git(worktree, "branch", "--show-current"), branch);
});
