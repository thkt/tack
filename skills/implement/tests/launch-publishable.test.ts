/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  legacyReview,
  commitChange,
  recordedBase,
  headOf,
  ISSUE_REPLY,
  REPO_REPLY,
  remotesOf,
  git,
  type Fixture,
  fixture,
  ghPullsArgsPath,
  fakeGh,
  fakeGit,
  run,
  prepare,
  outputOf,
  assertStopped,
  publicationStop,
  worktreeOf,
  launchPathOf,
  launchRecord,
  rejected,
  rewriteLaunch,
  lastReview,
  fakeRounds,
  roundCalls,
  runLaunch,
  ranOk,
  CHANGED_BODY,
  launchFile,
  indexBroken,
  assertUnlocked,
  assertPublication,
  BRANCH,
  publishable,
  acceptedWithChanges,
  committed,
  PR_URL,
  builtBodyAt,
  matchingPull,
  publishedReady,
  withPulls,
  published,
  PULL_UNREADABLE_DETAIL,
  publishedOnce,
  publicationsOf,
  reviewedEdit,
  stackCommit,
  stacked,
  pullWithHead,
  recordedNoPrDetail,
  sha256,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

const notAcceptedDetail = (f: Fixture, action: string): string =>
  `run would call ${action} next for ${worktreeOf(f)}, so the current working tree has no accepted review against the agreed Issue. Resume the worktree first.`;

function assertPublishFields(f: Fixture, head = headOf(f), pull = {}) {
  const result = publishable(f);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assertPublication(
    f,
    outputOf(result),
    "publishable",
    head,
    launchRecord(worktreeOf(f)).base,
    pull,
  );
  assertUnlocked(f);
}

test("publishable on a worktree whose reviewed tree is one commit on the base succeeds with the twelve publish fields in order, starts no claude, and keeps launch.json and HEAD", () => {
  const f = committed();
  const worktree = worktreeOf(f);
  fakeRounds(f, {});
  const before = launchFile(f);
  const head = git(worktree, "rev-parse", "HEAD");
  assertPublishFields(f, head);
  const args = readFileSync(ghPullsArgsPath(f), "utf8").split("\n");
  for (const arg of [
    "api",
    "repos/owner/repo/pulls",
    "state=open",
    `head=owner:${BRANCH}`,
  ])
    assert.ok(args.includes(arg), arg);
  assert.equal(git(worktree, "rev-parse", "HEAD^{tree}"), lastReview(f).tree);
  assert.deepEqual(roundCalls(f), []);
  assert.equal(launchFile(f), before);
  assert.equal(git(worktree, "rev-parse", "HEAD"), head);
});

function assertBothStop(
  f: Fixture,
  reason: string,
  env: Record<string, string> = {},
  worktree = worktreeOf(f),
) {
  const path = join(
    git(
      worktree,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "agent-gate",
    ),
    "launch.json",
  );
  const record = () => (existsSync(path) ? readFileSync(path, "utf8") : null);
  const before = record();
  const check = (action: "publishable" | "published") => {
    const out = assertStopped(run(f, { action, worktree }, env), reason);
    assert.equal(out.action, action);
    assert.equal(record(), before, reason);
    return out;
  };
  const out = check("publishable");
  assert.deepEqual(check("published"), { ...out, action: "published" });
  return out;
}

test("publishable on a worktree that only prepare ran stops with not-accepted naming implement", () => {
  const f = fixture();
  assert.equal(prepare(f).status, 0);
  const out = assertBothStop(f, "not-accepted");
  assert.equal(out.action, "publishable");
  assert.equal(out.detail, notAcceptedDetail(f, "implement"));
});

test("publishable on a worktree whose first review left a required finding stops with not-accepted naming repair", () => {
  const f = rejected();
  const out = assertBothStop(f, "not-accepted");
  assert.equal(out.detail, notAcceptedDetail(f, "repair"));
});

test("publishable on an accepted worktree edited and committed after the review stops with not-accepted naming review", () => {
  const f = acceptedWithChanges();
  writeFileSync(join(worktreeOf(f), "README.md"), "edited after the review\n");
  commitChange(f);
  const out = assertBothStop(f, "not-accepted");
  assert.equal(out.detail, notAcceptedDetail(f, "review"));
});

test("publishable on an accepted worktree whose Issue body changed stops with requirements-changed and the detail run gives", () => {
  const f = committed();
  fakeGh(f, CHANGED_BODY);
  const out = assertBothStop(f, "requirements-changed");
  assert.equal(
    out.detail,
    assertStopped(runLaunch(f), "requirements-changed").detail,
  );
});

test("publishable on a directory prepare did not set up stops with not-prepared", () => {
  const f = fixture();
  assertBothStop(f, "not-prepared", {}, f.repo);
});

test("publishable on a committed worktree stops with not-done when git cannot read the worktree", () => {
  const f = publishedReady();
  indexBroken(f);
  const out = assertBothStop(f, "not-done");
  assert.ok(
    String(out.detail).startsWith(
      `git could not read the state of the worktree ${worktreeOf(f)}: `,
    ),
    String(out.detail),
  );
});

test("publishable rejects uncommitted, partially committed and split changes even when the final tree matches", () => {
  const f = acceptedWithChanges();
  const worktree = worktreeOf(f);
  git(worktree, "reset", "-q", "--soft", recordedBase(f));
  const uncommitted = /^The worktree .* has uncommitted changes: /;
  assert.match(String(assertBothStop(f, "not-done").detail), uncommitted);
  git(worktree, "commit", "-q", "-m", "first", "--", "NEW.md");
  assert.match(String(assertBothStop(f, "not-done").detail), uncommitted);
  git(worktree, "commit", "-q", "-am", "second");
  assert.equal(git(worktree, "rev-parse", "HEAD^{tree}"), lastReview(f).tree);
  assert.match(
    String(assertBothStop(f, "not-done").detail),
    /^HEAD of the worktree /,
  );
});

test("publishable takes the base branch from launch.json's base_branch and succeeds when the base commit has no .dotagents.json", () => {
  const f = committed();
  const worktree = worktreeOf(f);
  assert.notEqual(
    spawnSync(
      "git",
      [
        "cat-file",
        "-e",
        `${String(launchRecord(worktree).base)}:.dotagents.json`,
      ],
      { cwd: worktree },
    ).status,
    0,
  );
  rewriteLaunch(f, (stored) => ({ ...stored, base_branch: "develop" }));
  const result = publishable(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(outputOf(result).base_branch, "develop");
});

test("missing base branches and malformed restrictions stop publication and automatic work without rewriting launch.json", () => {
  for (const fields of [
    { base_branch: undefined },
    { base_branch: "" },
    { capture_required: "true" },
    { no_publish: 1 },
    { check_required: null },
  ]) {
    const f = committed();
    rewriteLaunch(f, (stored) => ({ ...stored, ...fields }));
    const before = launchFile(f);
    assertBothStop(f, "not-prepared");
    assertStopped(runLaunch(f), "not-prepared");
    assert.equal(launchFile(f), before);
  }
});

test("publication checks reject a different host or remote without exposing the Issue", () => {
  const f = publishedReady();
  const host = assertBothStop(f, "gh-host", { GH_HOST: "ghe.example.com" });
  assert.equal(
    host.detail,
    "GH_HOST points at ghe.example.com. launch.ts handles only github.com.",
  );
  assert.ok(!("issue" in host));
  fakeGit(f, remotesOf("origin", "https://github.com/other/repo.git"));
  const remote = assertBothStop(f, "remote-mismatch");
  assert.equal(
    remote.detail,
    `The fetch and push URLs of remote origin in ${worktreeOf(f)} point at other/repo, not at owner/repo on github.com. Fix the remote.`,
  );
  assert.ok(!("issue" in remote));
});

test("publication checks require a readable matching repository with push permission", () => {
  const f = committed();
  const pulls = JSON.stringify([matchingPull(f)]);
  const check = (reason: string, repo: Record<string, unknown> | null) => {
    fakeGh(f, ISSUE_REPLY, repo, { pulls });
    const out = assertBothStop(f, reason);
    assert.ok(!("issue" in out));
    return out.detail;
  };
  assert.match(
    String(check("repo-unreadable", null)),
    /^gh could not read the repository owner\/repo: /,
  );
  assert.equal(
    check("repository-mismatch", {
      ...REPO_REPLY,
      nameWithOwner: "other/repo",
    }),
    "GitHub names the repository other/repo, which differs from owner/repo, the repository that remote origin points at.",
  );
  assert.equal(
    check("no-permission", { ...REPO_REPLY, viewerPermission: "READ" }),
    "The permission of the gh user on owner/repo is READ, which cannot push.",
  );
});

test("publishable stops with no-actor when gh api user fails or prints only whitespace", () => {
  const f = committed();
  const pulls = JSON.stringify([matchingPull(f)]);
  for (const user of [null, "  \n"]) {
    fakeGh(f, ISSUE_REPLY, REPO_REPLY, { user, pulls });
    const out = assertBothStop(f, "no-actor");
    assert.equal(
      out.detail,
      "gh api user returned no login. Fix the gh authentication.",
      String(user),
    );
  }
});

test("publishable trims the whitespace around the login gh api user prints", () => {
  const f = committed();
  fakeGh(f, ISSUE_REPLY, REPO_REPLY, { user: "  launch-test  \n" });
  const result = publishable(f);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(outputOf(result).actor, "launch-test");
});

test("publishable stops with pulls-unreadable when listing the open pull requests fails or returns a JSON object", () => {
  const f = committed();
  for (const pulls of [null, '{"message":"Not Found"}']) {
    fakeGh(f, ISSUE_REPLY, REPO_REPLY, { pulls });
    const out = assertBothStop(f, "pulls-unreadable");
    const head = `gh could not list the open pull requests of owner/repo for the branch ${BRANCH}: `;
    assert.ok(String(out.detail).startsWith(head), String(out.detail));
  }
});

test("publishable stops with branch-pr-exists naming the html_url, or unknown, when an open pull request of the repository uses the branch", () => {
  const f = committed();
  for (const [url, shown] of [
    [
      "https://github.com/owner/repo/pull/7",
      "https://github.com/owner/repo/pull/7",
    ],
    [undefined, "unknown"],
  ] as const) {
    const pull = {
      head: { ref: BRANCH, repo: { full_name: "owner/repo" } },
      html_url: url,
    };
    fakeGh(f, ISSUE_REPLY, REPO_REPLY, { pulls: JSON.stringify([pull]) });
    const out = assertStopped(publishable(f), "branch-pr-exists");
    assert.equal(
      out.detail,
      `An open pull request already uses the branch ${BRANCH}: ${shown}.`,
    );
  }
});

test("publishable succeeds when the open pull requests use the branch only from a fork, or use only other branches", () => {
  const pullsOf = (ref: string, fullName: string) =>
    JSON.stringify([
      {
        head: { ref, repo: { full_name: fullName } },
        html_url: "https://github.com/owner/repo/pull/8",
      },
    ]);
  const f = committed();
  for (const pulls of [
    pullsOf(BRANCH, "fork/repo"),
    pullsOf("feat/1-other-branch", "owner/repo"),
  ]) {
    fakeGh(f, ISSUE_REPLY, REPO_REPLY, { pulls });
    const result = publishable(f);
    assert.equal(result.status, 0, `${pulls}: ${result.stdout}`);
  }
});

const unreadablePublicationsDetail = (f: Fixture): string =>
  `The last entry of publications in ${launchPathOf(f)} lacks a commit, a positive safe integer number, or a url. launch.ts does not repair it.`;

const alreadyPublishedDetail = (f: Fixture, published: string): string =>
  `HEAD of ${worktreeOf(f)} is the commit ${published} that ${PR_URL} already has, and it holds the reviewed tree. There is nothing to push.`;

const stackedMismatchDetail = (names: string): string =>
  `The pull request ${PR_URL} differs from the publication launch.json records: ${names}.`;

const alreadyPushedDetail = (head: string): string =>
  `The pull request ${PR_URL} already has the commit ${head} as its head.`;

const assertPublishableStops = publicationStop("publishable");

test("publishable and published stop with publications-unreadable and keep launch.json when the last publication lacks a commit, has number 0, has an empty url, or is not an object", () => {
  const breaks: [string, (last: Record<string, unknown>) => unknown][] = [
    ["no commit", ({ commit: _commit, ...rest }) => rest],
    ["number 0", (last) => ({ ...last, number: 0 })],
    [
      "unsafe number",
      (last) => ({ ...last, number: Number.MAX_SAFE_INTEGER + 1 }),
    ],
    [
      "foreign url",
      (last) => ({ ...last, url: "https://github.com/other/repo/pull/9" }),
    ],
    ["empty url", (last) => ({ ...last, url: "" })],
    ["not an object", () => "not an object"],
  ];
  const f = publishedOnce();
  const [record] = publicationsOf(f);
  for (const [label, change] of breaks) {
    rewriteLaunch(f, (stored) => ({
      ...stored,
      publications: [change(record)],
    }));
    assert.equal(
      assertBothStop(f, "publications-unreadable").detail,
      unreadablePublicationsDetail(f),
      label,
    );
  }
});

test("publishable succeeds as a first publication with the twelve fields when publications is an empty array or not an array", () => {
  const f = committed();
  for (const publications of [[], "not an array"]) {
    rewriteLaunch(f, (stored) => ({ ...stored, publications }));
    assertPublishFields(f);
  }
});

for (const stage of ["first", "stacked"]) {
  test(`a hidden difference between the reviewed files and the ${stage} commit calls for human review`, () => {
    const f = stage === "first" ? committed() : stacked().f;
    const worktree = worktreeOf(f);
    const path = join(worktree, "README.md");
    const reviewed = readFileSync(path);
    writeFileSync(path, "unreviewed\n");
    git(worktree, "commit", "--amend", "--no-edit", "--", "README.md");
    git(worktree, "update-index", "--assume-unchanged", "README.md");
    writeFileSync(path, reviewed);
    const head = git(worktree, "rev-parse", "HEAD");
    const detail = String(assertBothStop(f, "commit-mismatch").detail);
    assert.ok(detail.includes(String(lastReview(f).tree)));
    assert.ok(detail.includes(head));
    assert.match(detail, /\b(human|user)\b/i);
    assert.equal(git(worktree, "rev-parse", "HEAD"), head);
    assert.deepEqual(readFileSync(path), reviewed);
  });
}

test("publishable and published stop with not-done when no publication is recorded and HEAD is a merge commit whose first parent is the base", () => {
  const f = committed();
  const worktree = worktreeOf(f);
  const base = String(launchRecord(worktree).base);
  const other = git(f.origin, "rev-parse", "main~1");
  const merge = git(
    worktree,
    "commit-tree",
    String(lastReview(f).tree),
    "-p",
    base,
    "-p",
    other,
    "-m",
    "merge",
  );
  git(worktree, "reset", "-q", "--soft", merge);
  assert.equal(git(worktree, "rev-parse", "HEAD^"), base);
  assert.match(
    String(assertBothStop(f, "not-done").detail),
    /^HEAD of the worktree /,
  );
});

test("publishable and published stop with not-done when HEAD is the published commit and the reviewed change is not committed", () => {
  const f = publishedOnce();
  const published = headOf(f);
  reviewedEdit(f, "reviewed but not committed\n");
  git(worktreeOf(f), "reset", "-q", "--soft", published);
  assert.match(
    String(assertBothStop(f, "not-done").detail),
    /^The worktree .* has uncommitted changes: /,
  );
});

test("publishable and published stop with not-done when the parent of HEAD is not the published commit", () => {
  const f = publishedOnce();
  const recorded = git(f.origin, "rev-parse", "main~1");
  assert.notEqual(recorded, headOf(f));
  assert.notEqual(recorded, git(worktreeOf(f), "rev-parse", "HEAD^"));
  rewriteLaunch(f, (stored) => ({
    ...stored,
    publications: [{ ...publicationsOf(f)[0], commit: recorded }],
  }));
  assert.match(
    String(assertBothStop(f, "not-done").detail),
    new RegExp(`neither the commit to stack the change on \\(${recorded}\\)`),
  );
});

test("publishable and published stop with not-done when HEAD is a merge commit whose first parent is the published commit", () => {
  const f = publishedOnce();
  const worktree = worktreeOf(f);
  const published = git(worktree, "rev-parse", "HEAD");
  reviewedEdit(f, "merged change\n");
  const merge = git(
    worktree,
    "commit-tree",
    String(lastReview(f).tree),
    "-p",
    published,
    "-p",
    String(launchRecord(worktree).base),
    "-m",
    "merge",
  );
  git(worktree, "add", "-A");
  git(worktree, "reset", "-q", "--soft", merge);
  assert.equal(git(worktree, "rev-parse", "HEAD^{tree}"), lastReview(f).tree);
  assert.match(
    String(assertBothStop(f, "not-done").detail),
    new RegExp(`neither the commit to stack the change on \\(${published}\\)`),
  );
});

test("publishable on the published commit right after published succeeds stops with already-published", () => {
  const f = publishedOnce();
  const out = assertPublishableStops(f, "already-published");
  assert.equal(out.detail, alreadyPublishedDetail(f, headOf(f)));
});

test("publishable on a commit stacked on the published commit succeeds with the fourteen fields in order when the pull request matches, and keeps launch.json", () => {
  const { f, published } = stacked();
  const worktree = worktreeOf(f);
  assert.equal(
    publicationsOf(f)[0].body_digest,
    sha256(String(builtBodyAt(f, published))),
  );
  withPulls(f, [pullWithHead(f, published)]);
  const before = launchFile(f);
  assertPublishFields(f, git(worktree, "rev-parse", "HEAD"), {
    number: 9,
    url: PR_URL,
  });
  assert.equal(launchFile(f), before);
});

test("publishable on a stacked commit stops with no-pr naming the recorded pull request when no open pull request uses the branch", () => {
  const { f } = stacked();
  withPulls(f, []);
  assert.equal(assertPublishableStops(f, "no-pr").detail, recordedNoPrDetail);
});

test("publishable on a stacked commit stops with several-prs, and with pulls-unreadable when the list fails or the selected pull request has no number", () => {
  const { f, published } = stacked();
  const second = "https://github.com/owner/repo/pull/11";
  withPulls(f, [
    pullWithHead(f, published),
    pullWithHead(f, published, { number: 11, html_url: second }),
  ]);
  assert.equal(
    assertPublishableStops(f, "several-prs").detail,
    `2 open pull requests of owner/repo use the branch ${BRANCH}: ${PR_URL}, ${second}.`,
  );
  fakeGh(f, ISSUE_REPLY, REPO_REPLY, { pulls: null });
  const failed = assertPublishableStops(f, "pulls-unreadable");
  assert.ok(
    String(failed.detail).startsWith(
      `gh could not list the open pull requests of owner/repo for the branch ${BRANCH}: `,
    ),
    String(failed.detail),
  );
  withPulls(f, [pullWithHead(f, published, { number: undefined })]);
  assert.equal(
    assertPublishableStops(f, "pulls-unreadable").detail,
    PULL_UNREADABLE_DETAIL,
  );
});

test("publishable on a stacked commit stops with already-pushed when the pull request head is HEAD, even when the pull request is not a draft", () => {
  const { f } = stacked();
  const head = headOf(f);
  for (const extra of [{}, { draft: false }]) {
    withPulls(f, [pullWithHead(f, head, extra)]);
    assert.equal(
      assertPublishableStops(f, "already-pushed").detail,
      alreadyPushedDetail(head),
      JSON.stringify(extra),
    );
  }
});

test("publishable on a stacked commit stops with pr-mismatch naming only the one field that differs from the recorded publication", () => {
  const { f, published } = stacked();
  const cases: [string, Record<string, unknown>][] = [
    ["state", { state: "closed" }],
    ["number", { number: 12 }],
    ["draft", { draft: false }],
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
  ];
  for (const [name, change] of cases) {
    withPulls(f, [pullWithHead(f, published, change)]);
    assert.equal(
      assertPublishableStops(f, "pr-mismatch").detail,
      stackedMismatchDetail(name),
      name,
    );
  }
});

test("publishable on a stacked commit names every differing field as number, draft, author, head, base in that order", () => {
  const { f } = stacked();
  withPulls(f, [
    matchingPull(f, {
      number: 12,
      draft: false,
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
    assertPublishableStops(f, "pr-mismatch").detail,
    stackedMismatchDetail("number, draft, author, head, base"),
  );
});

test("publishable on a second stacked commit compares the pull request head with the second publication, not the first", () => {
  const { f } = stacked();
  withPulls(f, [matchingPull(f)]);
  assert.equal(published(f).status, 0);
  const [first, second] = publicationsOf(f);
  stackCommit(f, "second stacked change\n");
  withPulls(f, [pullWithHead(f, String(second.commit))]);
  assertPublishFields(f, headOf(f), { number: 9, url: PR_URL });
  withPulls(f, [pullWithHead(f, String(first.commit))]);
  assert.equal(
    assertPublishableStops(f, "pr-mismatch").detail,
    stackedMismatchDetail("head"),
  );
});

test("a publication before the last one that lacks every field does not stop publishable, which stops with already-published on the published commit", () => {
  const f = publishedOnce();
  rewriteLaunch(f, (stored) => ({
    ...stored,
    publications: [{}, publicationsOf(f)[0]],
  }));
  const out = assertPublishableStops(f, "already-published");
  assert.equal(out.detail, alreadyPublishedDetail(f, headOf(f)));
});

const bodyChangedDetail = `The body of the pull request ${PR_URL} changed after launch.ts recorded it. launch.ts does not overwrite a change someone else made. A human decides how to keep it.`;

test("publishable on a stacked commit stops with body-changed when the pull request body has one more character or is null", () => {
  const { f, published: first } = stacked();
  for (const body of [`${builtBodyAt(f, first)}x`, null]) {
    withPulls(f, [pullWithHead(f, first, { body })]);
    assert.equal(
      assertPublishableStops(f, "body-changed").detail,
      bodyChangedDetail,
      String(body),
    );
  }
});

test("publishable on a stacked commit stops with pr-mismatch without naming body when a field and the body both differ", () => {
  const { f, published: first } = stacked();
  withPulls(f, [
    pullWithHead(f, first, { draft: false, body: `${builtBodyAt(f, first)}x` }),
  ]);
  assert.equal(
    assertPublishableStops(f, "pr-mismatch").detail,
    stackedMismatchDetail("draft"),
  );
});

for (const digest of [undefined, "invalid"]) {
  test(`publishable cannot verify a stacked change with digest ${digest}`, () => {
    const { f, published } = stacked();
    rewriteLaunch(f, (stored) => ({
      ...stored,
      publications: [{ ...publicationsOf(f)[0], body_digest: digest }],
    }));
    withPulls(f, [pullWithHead(f, published, { body: "someone else's edit" })]);
    assertPublishableStops(f, "publications-unreadable");
  });
}

function assertBlockedRecord(f: Fixture, reason: string) {
  const before = launchFile(f);
  assert.deepEqual(assertStopped(runLaunch(f), reason).steps, []);
  assertBothStop(f, reason);
  assert.deepEqual(
    assertStopped(runLaunch(f, { restrictions: { no_publish: true } }), reason)
      .steps,
    [],
  );
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.equal(summary.ok, true);
  assert.equal(launchFile(f), before);
  return summary;
}

test("a legacy review without a verdict still uses its required findings", () => {
  for (const setup of [committed, rejected]) {
    const f = setup();
    const review = { ...legacyReview(lastReview(f)), verdict: undefined };
    rewriteLaunch(f, (stored) => ({ ...stored, reviews: [review] }));
    const before = launchFile(f);
    if (setup === committed) {
      assertPublishFields(f);
      assert.deepEqual(ranOk(f).steps, []);
    } else {
      assert.equal(
        assertBothStop(f, "not-accepted").detail,
        notAcceptedDetail(f, "repair"),
      );
    }
    assert.equal(launchFile(f), before);
  }
});

for (const [count, setup, contradiction] of [
  ["no", committed, "rejected"],
  ["open", rejected, "accepted"],
] as const) {
  for (const verdict of [contradiction, "unknown", 42, null]) {
    test(`invalid verdict ${verdict} with ${count} required findings blocks publication and automatic work`, () => {
      const f = setup();
      const review = { ...lastReview(f), verdict };
      rewriteLaunch(f, (stored) => ({ ...stored, reviews: [review] }));
      fakeRounds(f, {});
      assert.deepEqual(assertBlockedRecord(f, "review-inconsistent").reviews, [
        review,
      ]);
      assert.deepEqual(roundCalls(f), []);
    });
  }
}

for (const check_required of [false, true]) {
  test(`no check history with check_required=${check_required}`, () => {
    const f = committed();
    rewriteLaunch(f, (stored) => ({
      ...stored,
      check_required,
      checks: undefined,
    }));
    if (check_required) {
      assertStopped(publishable(f), "check-unverified");
      assert.deepEqual(
        assertStopped(runLaunch(f), "check-unverified").steps,
        [],
      );
    } else {
      assertPublishFields(f);
      assert.deepEqual(ranOk(f).steps, []);
    }
  });

  for (const prior of [false, true]) {
    for (const [last, expected] of [
      [{ outcome: "unknown" }, "check-unverified"],
      [{ outcome: "passed", exit_code: 1 }, "check-unverified"],
      [{ outcome: "passed", exit_code: null }, "check-unverified"],
      [{ outcome: "passed" }, "check-unverified"],
      [{ outcome: "passed", exit_code: "0" }, "check-unverified"],
      [{ outcome: "passed", exit_code: 0 }, check_required ? "legacy" : "done"],
      [{ outcome: "failed", exit_code: 1 }, "check-failed"],
    ] as const) {
      test(`last check ${JSON.stringify(last)}, check_required=${check_required}, prior failure=${prior}`, () => {
        const f = committed();
        const tree = lastReview(f).tree;
        const check = { tree, action: "implement", ...last };
        const checks = prior
          ? [
              { tree, action: "implement", outcome: "failed", exit_code: 1 },
              check,
            ]
          : [check];
        rewriteLaunch(f, (stored) => ({ ...stored, check_required, checks }));
        if (expected === "check-failed") {
          assertStopped(publishable(f), "not-accepted");
          assertStopped(runLaunch(f), "check-failed");
        } else if (expected === "legacy") {
          assertBothStop(f, "check-unverified");
          assert.deepEqual(
            assertStopped(runLaunch(f), "check-unverified").steps,
            [],
          );
        } else if (expected === "done") {
          assertPublishFields(f);
          assert.deepEqual(ranOk(f).steps, []);
        } else {
          assert.deepEqual(assertBlockedRecord(f, expected).last_check, check);
        }
      });
    }
  }
}

test("duplicate review rounds block publication and automatic work without hiding or changing the history", () => {
  const f = committed();
  const review = lastReview(f);
  const reviews = [1, 1, 2].map((round) => ({ ...review, round }));
  rewriteLaunch(f, (stored) => ({ ...stored, reviews }));
  const before = launchFile(f);
  assert.deepEqual(
    assertBlockedRecord(f, "review-inconsistent").reviews,
    reviews,
  );
  const worktree = worktreeOf(f);
  assertStopped(run(f, { action: "publish", worktree }), "review-inconsistent");
  assertStopped(run(f, ["resume", worktree]), "review-inconsistent");
  const local = run(f, ["resume", worktree, "--inspect", "local"]);
  assert.equal(local.status, 0, local.stderr);
  assert.deepEqual(
    (outputOf(local).summary as { reviews: unknown }).reviews,
    reviews,
  );
  assert.equal(launchFile(f), before);
});
