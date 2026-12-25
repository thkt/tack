/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  type PublishGh,
  fakePublishGh,
  ghCallsOf,
  onOrigin,
  originBranchOf,
  publish,
} from "./_publish-fixture.ts";
import {
  ASSESSMENTS,
  ASSET_A,
  BRANCH,
  CHANGED_BODY,
  CLEAN,
  SELF_OPTIONAL,
  shaped,
  CLIP,
  FEATURE_TITLE,
  REPO_REPLY,
  type Fixture,
  ISSUE,
  writeBody,
  LIST,
  PR_URL,
  mismatchDetail,
  assertStopped,
  bodyText,
  bothAttached,
  builtBodyAt,
  committed,
  captureAt,
  fakeGit,
  fakeReviewer,
  git,
  headOf,
  assertUnlocked,
  assertPublication,
  imageAttached,
  launchRecord,
  assertSucceeded,
  outputOf,
  commitChange,
  publicationsOf,
  published,
  publishedOnce,
  rejected,
  remotesOf,
  replaceAfterPreparation,
  review,
  publicationReply,
  rewriteLaunch,
  sha256,
  stacked,
  twoMedia,
  withMedia,
  worktreeOf,
  interceptGit,
  reused,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

const OTHER_SHA = "0".repeat(40);

const publicationCount = (f: Fixture): number => {
  const publications = launchRecord(worktreeOf(f)).publications;
  return Array.isArray(publications) ? publications.length : 0;
};

const succeeded = (f: Fixture): Record<string, unknown> => {
  return assertSucceeded(publish(f));
};

const flagsOf = (args: string[], flag: string): string[] =>
  args.flatMap((arg, at) => (arg === flag ? [args[at + 1]] : []));

const addNotes = (f: Fixture): void => {
  writeFileSync(join(worktreeOf(f), "notes.md"), "notes\n");
  commitChange(f);
  assert.equal(outputOf(captureAt(f)).ok, true);
  fakeReviewer(f, CLEAN);
  assert.equal(outputOf(review(f)).verdict, "accepted");
};

const stackedOnOrigin = (): { f: Fixture; published: string } => {
  const { f, published } = stacked();
  fakePublishGh(f);
  onOrigin(f, published, {
    number: 9,
    body: String(builtBodyAt(f, published)),
  });
  return { f, published };
};

const stackedAndPushed = (prBody: (f: Fixture) => string): Fixture => {
  const { f } = stacked();
  fakePublishGh(f);
  onOrigin(f, headOf(f), { number: 9, body: prBody(f) });
  return f;
};

test("publish opens the pull request into launch.json's base_branch, and published accepts that pull request and records the same base_branch", () => {
  const f = committed();
  rewriteLaunch(f, (stored) => ({ ...stored, base_branch: "develop" }));
  fakePublishGh(f);
  const out = succeeded(f);
  assert.equal(out.base_branch, "develop");
  const [{ args }] = ghCallsOf(f, "create");
  assert.deepEqual(flagsOf(args, "--base"), ["develop"]);
  assert.equal(publicationsOf(f)[0].base_branch, "develop");
  const result = published(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(outputOf(result).base_branch, "develop");
  const publications = publicationsOf(f);
  assert.equal(publications.length, 2);
  assert.equal(publications[1].base_branch, "develop");
});

test("publish on a committed accepted worktree pushes the commit to the branch, opens one draft pull request, records the publication, and prints the published fields with pushed and created", () => {
  const f = committed();
  fakePublishGh(f);
  const commit = headOf(f);
  const out = succeeded(f);
  assert.equal(originBranchOf(f), commit);
  const creates = ghCallsOf(f, "create");
  assert.equal(creates.length, 1);
  const { args } = creates[0];
  assert.ok(args.includes("--draft"));
  assert.equal(flagsOf(args, "--repo")[0], "owner/repo");
  assert.equal(flagsOf(args, "--base")[0], "main");
  assert.equal(flagsOf(args, "--head")[0], BRANCH);
  assert.equal(flagsOf(args, "--title")[0], `${FEATURE_TITLE} (#${ISSUE})`);
  assert.equal(flagsOf(args, "--body-file")[0], "-");
  assert.deepEqual(ghCallsOf(f, "edit"), []);
  const publications = publicationsOf(f);
  assert.equal(publications.length, 1);
  assert.equal(publications[0].commit, commit);
  assert.equal(publications[0].body_digest, sha256(creates[0].body!));
  assertPublication(
    f,
    out,
    "publish",
    commit,
    launchRecord(worktreeOf(f)).base,
    {
      number: 9,
      url: PR_URL,
      body_digest: publications[0].body_digest,
      at: publications[0].at,
    },
    { pushed: true, created: true, attached: false },
  );
  assertUnlocked(f);
});

for (const [call, index] of [
  ["repo", 2],
  ["issue", 3],
] as const) {
  test(`publish keeps the reviewed commit when HEAD moves during the ${call} lookup`, () => {
    const f = committed();
    const commit = headOf(f);
    fakePublishGh(f, {
      during: {
        call,
        index,
        shell:
          "echo later >> later.md && git add later.md && git commit -q -m later",
      },
    });
    const out = succeeded(f);
    assert.notEqual(headOf(f), commit);
    assert.equal(originBranchOf(f), commit);
    assert.equal(publicationsOf(f)[0].commit, commit);
    assert.equal(out.commit, commit);
  });
}

test("body uses the reviewed commit and media when HEAD moves during repository lookup", () => {
  const f = withMedia();
  const commit = headOf(f);
  fakePublishGh(f, {
    during: {
      call: "repo",
      index: 1,
      shell:
        'mkdir -p capture-media && cp "$LOGS/shot.png" capture-media/extra.png && git add capture-media/extra.png && git commit -q -m extra',
    },
  });
  const out = outputOf(writeBody(f, worktreeOf(f)));
  assert.notEqual(headOf(f), commit);
  assert.equal(out.commit, commit);
  assert.deepEqual(out.media, [LIST]);
});

test("publish stops with the reason publishable gives, and neither pushes nor opens a pull request", () => {
  const cases: [
    string,
    () => Fixture,
    Record<string, string>,
    (f: Fixture) => void,
  ][] = [
    ["not-accepted", rejected, {}, () => {}],
    [
      "remote-mismatch",
      committed,
      {},
      (f) =>
        fakeGit(f, remotesOf("origin", "https://github.com/other/repo.git")),
    ],
    ["gh-host", committed, { GH_HOST: "example.com" }, () => {}],
    [
      "no-permission",
      committed,
      {},
      (f) =>
        fakePublishGh(f, { repo: { ...REPO_REPLY, viewerPermission: "READ" } }),
    ],
    ["already-published", publishedOnce, {}, () => {}],
  ];
  for (const [reason, arrange, env, change] of cases) {
    const f = arrange();
    fakePublishGh(f);
    change(f);
    const before = launchRecord(worktreeOf(f)).publications;
    assertStopped(
      publish(
        f,
        env,
        reason === "already-published" ? undefined : "0".repeat(64),
      ),
      reason,
    );
    assert.equal(originBranchOf(f), null, reason);
    assert.deepEqual(ghCallsOf(f, "create"), [], reason);
    assert.deepEqual(launchRecord(worktreeOf(f)).publications, before, reason);
  }
});

test("publish stops with branch-pr-exists with recovery arguments when an open pull request already uses the branch", () => {
  const f = committed();
  fakePublishGh(f, { pr: { number: 9, body: "opened elsewhere\n" } });
  const out = assertStopped(publish(f), "branch-pr-exists");
  assert.deepEqual((out.next as { args: string[] }).args, [
    "resume",
    worktreeOf(f),
    "--recover",
    "published",
  ]);
  assert.equal(
    out.detail,
    `An open pull request already uses the branch ${BRANCH}: ${PR_URL}.`,
  );
  assert.equal(originBranchOf(f), null);
});

test("publish stops with push-failed when the remote branch is not an ancestor of the commit, and opens no pull request", () => {
  const f = committed();
  fakePublishGh(f);
  git(f.repo, "checkout", "-q", "-b", "diverged", "main");
  writeFileSync(join(f.repo, "diverged.md"), "diverged\n");
  git(f.repo, "add", "diverged.md");
  git(f.repo, "commit", "-q", "-m", "diverged");
  git(f.repo, "push", "-q", "origin", `diverged:refs/heads/${BRANCH}`);
  const diverged = git(f.repo, "rev-parse", "HEAD");
  const out = assertStopped(publish(f), "push-failed");
  assert.ok(
    String(out.detail).startsWith(
      `git push of ${headOf(f)} to refs/heads/${BRANCH} of origin exited 1: `,
    ),
    String(out.detail),
  );
  assert.ok(String(out.detail).length <= 500 + 200);
  assert.equal(originBranchOf(f), diverged);
  assert.deepEqual(ghCallsOf(f, "create"), []);
  assert.equal(publicationCount(f), 0);
});

test("publish stops with pr-create-failed when gh pr create fails without opening a pull request, and a second call succeeds without pushing", () => {
  const f = committed();
  fakePublishGh(f, { failCreate: [1] });
  const out = assertStopped(publish(f), "pr-create-failed");
  assert.equal(
    out.detail,
    "gh pr create exited 1: gh create failed on purpose",
  );
  assert.equal(originBranchOf(f), headOf(f));
  assert.equal(publicationCount(f), 0);
  const again = succeeded(f);
  assert.equal(again.pushed, false);
  assert.equal(again.created, true);
  assert.equal(ghCallsOf(f, "create").length, 2);
  assert.equal(publicationCount(f), 1);
});

test("publish stops with pr-create-failed when gh pr create prints no pull request URL", () => {
  const f = committed();
  fakePublishGh(f, { createStdout: "created\n" });
  const out = assertStopped(publish(f), "pr-create-failed");
  assert.equal(
    out.detail,
    "Expected a PR URL for owner/repo with a positive safe integer from gh pr create: created",
  );
  assert.equal(publicationCount(f), 0);
});

test("a new PR must match the create URL before attachment and again before recording", () => {
  const digest = sha256(bodyText(twoMedia()));
  const other = {
    live: { number: 123, html_url: "https://github.com/owner/repo/pull/123" },
  };
  for (const [plan, reason, edits] of [
    [
      { createStdout: "https://github.com/other/repo/pull/9" },
      "pr-create-failed",
      0,
    ],
    [
      { createStdout: "https://github.com/owner/repo/pull/9007199254740993" },
      "pr-create-failed",
      0,
    ],
    [{ createStdout: other.live.html_url }, "pr-mismatch", 0],
    [{ pulls: ["live", []] }, "no-pr", 0],
    [{ pulls: ["live", { live: { state: "closed" } }] }, "pr-mismatch", 0],
    [{ pulls: ["live", { live: { body: "human edit" } }] }, "pr-mismatch", 0],
    [
      { pulls: ["live", { live: { html_url: other.live.html_url } }] },
      "pr-mismatch",
      0,
    ],
    [{ pulls: ["live", "live", other] }, "pr-mismatch", 1],
  ] satisfies [PublishGh, string, number][]) {
    const f = twoMedia();
    fakePublishGh(f, plan);
    assertStopped(publish(f, {}, digest), reason);
    assert.equal(ghCallsOf(f, "edit").length, edits);
    assert.equal(publicationCount(f), 0);
  }
});

test("publish preserves an edited PR and its branch when the stored body digest is missing", () => {
  const { f, published } = stacked();
  fakePublishGh(f);
  onOrigin(f, published, { number: 9, body: "someone else's edit" });
  rewriteLaunch(f, (stored) => ({
    ...stored,
    publications: [{ ...publicationsOf(f)[0], body_digest: undefined }],
  }));
  const before = publicationsOf(f);
  const result = publish(f);
  assert.equal(originBranchOf(f), published);
  assert.deepEqual(ghCallsOf(f, "edit"), []);
  assert.deepEqual(publicationsOf(f), before);
  assertStopped(result, "publications-unreadable");
});

test("publish on one commit stacked on the published commit pushes it, edits the pull request once, and opens none", () => {
  const { f } = stackedOnOrigin();
  const out = succeeded(f);
  assert.equal(originBranchOf(f), headOf(f));
  assert.deepEqual(ghCallsOf(f, "create"), []);
  const edits = ghCallsOf(f, "edit");
  assert.equal(edits.length, 1);
  assert.equal(flagsOf(edits[0].args, "--body-file")[0], "-");
  assert.deepEqual(flagsOf(edits[0].args, "--attach"), []);
  assert.equal(out.pushed, true);
  assert.equal(out.created, false);
  assert.equal(out.attached, false);
  assert.equal(publicationsOf(f).length, 2);
  assert.equal(publicationsOf(f)[1].commit, headOf(f));
});

test("publish on a stacked commit already pushed stops with body-changed and edits nothing when the body matches neither the recorded digest nor the new body", () => {
  const f = stackedAndPushed(() => "someone rewrote the body\n");
  const out = assertStopped(publish(f), "body-changed", "ask");
  assert.equal(
    out.detail,
    `The body of the pull request ${PR_URL} changed after launch.ts recorded it. launch.ts does not overwrite a change someone else made. A human decides how to keep it.`,
  );
  assert.deepEqual(ghCallsOf(f, "edit"), []);
  assert.equal(publicationsOf(f).length, 1);
});

test("publish on a stacked commit already pushed edits the pull request once without pushing when the body has the recorded digest", () => {
  const f = stackedAndPushed((g) =>
    String(builtBodyAt(g, String(publicationsOf(g)[0].commit))),
  );
  const out = succeeded(f);
  assert.equal(ghCallsOf(f, "edit").length, 1);
  assert.equal(out.pushed, false);
  assert.equal(out.created, false);
  assert.equal(publicationsOf(f).length, 2);
});

test("publish on a stacked commit already pushed stops with pr-mismatch when the pull request is not a draft", () => {
  const { f } = stacked();
  fakePublishGh(f, { pulls: ["live", { live: { draft: false } }] });
  onOrigin(f, headOf(f), {
    number: 9,
    body: String(builtBodyAt(f, String(publicationsOf(f)[0].commit))),
  });
  const out = assertStopped(publish(f), "pr-mismatch");
  assert.ok(
    String(out.detail).includes(
      `differs from the publication launch.json records: draft.`,
    ),
    String(out.detail),
  );
  assert.deepEqual(ghCallsOf(f, "edit"), []);
});

test("the first publication of a commit with an image and a video opens the pull request, then attaches every media with one edit from a temporary directory, and records the digest of the attached body", () => {
  const f = twoMedia();
  fakePublishGh(f);
  const built = bodyText(f);
  const out = succeeded(f);
  assert.equal(ghCallsOf(f, "create")[0].body, built);
  assert.ok(built.includes("## Media"));
  assert.equal(ghCallsOf(f, "create").length, 1);
  const edits = ghCallsOf(f, "edit");
  assert.equal(edits.length, 1);
  assert.equal(edits[0].body, built);
  assert.equal(edits[0].args[2], "9");
  assert.equal(flagsOf(edits[0].args, "--body-file")[0], "-");
  assert.deepEqual(flagsOf(edits[0].args, "--attach"), [CLIP, LIST]);
  assert.ok(!existsSync(edits[0].cwd));
  assert.equal(out.attached, true);
  assert.equal(out.created, true);
  assert.equal(publicationsOf(f)[0].body_digest, sha256(bothAttached(built)));
  assert.equal(out.body_digest, sha256(bothAttached(built)));
});

const mediaStackedAndPushed = reused("mediaStackedAndPushed", (): Fixture => {
  const f = withMedia();
  fakePublishGh(f);
  succeeded(f);
  addNotes(f);
  return f;
});

test("a media pull request stacked with a Markdown-only commit is edited once with every media attached", () => {
  const f = mediaStackedAndPushed();
  const out = succeeded(f);
  const edits = ghCallsOf(f, "edit");
  assert.equal(edits.length, 2);
  assert.deepEqual(flagsOf(edits[1].args, "--attach"), [
    "capture-media/list.png",
  ]);
  assert.equal(out.pushed, true);
  assert.equal(out.created, false);
  assert.equal(out.attached, true);
  assert.equal(publicationsOf(f).length, 2);
});

test("publish on a media commit already pushed edits nothing when the pull request body already has every media attached", () => {
  const f = mediaStackedAndPushed();
  const attached = imageAttached(
    bodyText(f),
    "capture-media/list.png",
    ASSET_A,
  );
  onOrigin(f, headOf(f), { number: 9, body: attached });
  const out = succeeded(f);
  assert.equal(ghCallsOf(f, "edit").length, 1);
  assert.equal(out.pushed, false);
  assert.equal(out.attached, false);
  assert.equal(publicationsOf(f)[1].body_digest, sha256(attached));
});

test("publish on a media commit already pushed edits once with the media attached when the pull request body still holds the relative references", () => {
  const f = mediaStackedAndPushed();
  onOrigin(f, headOf(f), { number: 9, body: bodyText(f) });
  const out = succeeded(f);
  const edits = ghCallsOf(f, "edit");
  assert.equal(edits.length, 2);
  assert.deepEqual(flagsOf(edits[1].args, "--attach"), [
    "capture-media/list.png",
  ]);
  assert.equal(out.pushed, false);
  assert.equal(out.attached, true);
});

test("the first publication stops with pr-edit-failed when the attaching edit fails, records nothing, and a second call stops with branch-pr-exists", () => {
  const f = twoMedia();
  fakePublishGh(f, { failEdit: [1] });
  const out = assertStopped(publish(f), "pr-edit-failed", "verify");
  assert.deepEqual(out.next, {
    action: "verify",
    condition: "pr-attachments",
    pull: 9,
    args: ["resume", worktreeOf(f), "--recover", "published"],
  });
  assert.equal(out.detail, "gh pr edit exited 1: gh edit failed on purpose");
  assert.equal(publicationCount(f), 0);
  assertStopped(publish(f), "branch-pr-exists");
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.equal(ghCallsOf(f, "edit").length, 1);
  assert.equal(publicationCount(f), 0);
});

test("publish attaches the reviewed bytes when the image changes during repository lookup", () => {
  const f = withMedia();
  fakePublishGh(f, {
    during: {
      call: "repo",
      index: 2,
      shell:
        "mkdir -p capture-media && echo later > capture-media/list.png && git add capture-media && git commit -qm later",
    },
  });
  const commit = headOf(f);
  assert.equal(succeeded(f).commit, commit);
  assert.notEqual(headOf(f), commit);
  assert.deepEqual(
    readFileSync(join(f.logs, "attached-list.png")),
    readFileSync(join(f.logs, "shot.png")),
  );
});

test("a commit that adds a media to HEAD while publish runs is left out of the Media section and the attachments", () => {
  const f = withMedia();
  fakePublishGh(f, {
    during: {
      call: "issue",
      index: 3,
      shell:
        'mkdir -p capture-media && cp "$LOGS/shot.png" capture-media/extra.png && git add capture-media/extra.png && git commit -q -m extra',
    },
  });
  const commit = headOf(f);
  const out = succeeded(f);
  assert.notEqual(headOf(f), commit);
  const created = String(ghCallsOf(f, "create")[0].body);
  assert.ok(
    created.includes("![capture-media/list.png](capture-media/list.png)"),
  );
  assert.ok(!created.includes("extra.png"));
  assert.deepEqual(flagsOf(ghCallsOf(f, "edit")[0].args, "--attach"), [
    "capture-media/list.png",
  ]);
  assert.equal(out.commit, commit);
});

test("publish stops with the reason of the agreed Issue check and pushes nothing when the Issue changes or cannot be read after the first check", () => {
  const cases: [string, string][] = [
    ["requirements-changed", JSON.stringify(CHANGED_BODY)],
    ["issue-unreadable", "{}"],
  ];
  for (const [reason, reply] of cases) {
    const f = committed();
    writeFileSync(join(f.logs, "next-issue.json"), reply);
    fakePublishGh(f, {
      during: {
        call: "issue",
        index: 3,
        shell: 'cp "$LOGS/next-issue.json" "$LOGS/gh-reply.json"',
      },
    });
    assertStopped(publish(f), reason);
    assert.equal(originBranchOf(f), null, reason);
    assert.deepEqual(ghCallsOf(f, "create"), [], reason);
  }
});

test("publish stops with the reason published gives when the pull request read back differs and records nothing", () => {
  const cases = {
    head: {
      head: { ref: BRANCH, sha: OTHER_SHA, repo: { full_name: "owner/repo" } },
    },
    body: { body: "another body\n" },
    number: { number: 12 },
  };
  for (const [label, live] of Object.entries(cases)) {
    const f = committed();
    fakePublishGh(f, { pulls: ["live", { live }] });
    const out = assertStopped(publish(f), "pr-mismatch");
    assert.equal(out.detail, mismatchDetail(label), label);
    assert.equal(publicationCount(f), 0, label);
  }
});

test("publish records the digest and quotes references and NUL escapes in the PR body", () => {
  const f = committed();
  publicationReply(f, (independent) => ({
    ...independent,
    assessments: { ...ASSESSMENTS, code: "keeps \\u0000list as is" },
    handoff: ["see someone#7 and a/#7 for @someone@other"],
  }));
  fakePublishGh(f);
  const out = succeeded(f);
  const publications = publicationsOf(f);
  assert.equal(publications.length, 1);
  assert.equal(out.body_digest, publications[0].body_digest);
  const body = ghCallsOf(f, "create")[0].body!;
  assert.ok(body.includes("keeps \\^@list as is"));
  assert.ok(
    body.includes("see `someone#7` and `a/#7` for `@someone@other`"),
    body,
  );
});

test("publish requires renewed review of changed text before pushing, creating, editing or attaching", () => {
  for (const first of [true, false]) {
    const f = first ? twoMedia() : stackedOnOrigin().f;
    if (first) fakePublishGh(f);
    const head = headOf(f);
    const before = originBranchOf(f);
    const count = publicationCount(f);
    const digest = String(outputOf(writeBody(f)).body_digest);
    publicationReply(f, (review) => ({
      ...review,
      assessments: { ...ASSESSMENTS, tests: "Unverified on Windows" },
    }));
    assertStopped(publish(f, {}, digest), "no-assessments");
    assert.equal(writeBody(f).status, 0);
    const stopped = assertStopped(
      publish(f, {}, digest),
      "body-changed",
      "resume",
    );
    assert.deepEqual(stopped.next, {
      action: "resume",
      condition: "publication-request",
      args: ["resume", worktreeOf(f)],
    });
    assert.equal(headOf(f), head);
    assert.equal(originBranchOf(f), before);
    assert.equal(publicationCount(f), count);
    assert.deepEqual(ghCallsOf(f, "create"), []);
    assert.deepEqual(ghCallsOf(f, "edit"), []);
    const reviewed = bodyText(f);
    assert.match(reviewed, /Unverified on Windows/);
    assert.equal(publish(f, {}, sha256(reviewed)).status, 0);
    assert.equal(publicationCount(f), count + 1);
    assert.equal(originBranchOf(f), head);
    assert.equal(ghCallsOf(f, "edit")[0].body, reviewed);
    if (first) assert.equal(ghCallsOf(f, "create")[0].body, reviewed);
  }
});

test("a stale digest stops even when the same commit was already published", () => {
  const f = publishedOnce();
  fakePublishGh(f);
  const digest = String(outputOf(writeBody(f)).body_digest);
  publicationReply(f, (review) => ({
    ...review,
    handoff: ["Review the updated constraint"],
  }));
  assert.equal(writeBody(f).status, 0);
  assertStopped(publish(f, {}, digest), "body-changed");
  assert.equal(publicationCount(f), 1);
  assertStopped(publish(f), "already-published");
});

test("publish confirms the sent body and attachments even if a later media diff fails", () => {
  const f = twoMedia();
  const failDiff =
    'if [ "$1" = diff ] && [ -f "$LOGS/uploaded" ]; then exit 1; fi';
  interceptGit(f, failDiff);
  fakePublishGh(f, {
    during: { call: "edit", index: 1, shell: 'touch "$LOGS/uploaded"' },
  });
  const reviewed = bodyText(f);
  const digest = sha256(bothAttached(reviewed));
  const result = publish(f, {}, sha256(reviewed));
  assert.equal(result.status, 0, result.stdout);
  assert.equal(outputOf(result).body_digest, digest);
  assert.deepEqual(
    publicationsOf(f).map((entry) => entry.body_digest),
    [digest],
  );
  assert.equal(outputOf(published(f)).ok, true);
  assert.equal(publicationCount(f), 2);
});

test("body accepts and renders the same review even when launch.json changes during the action", () => {
  const f = committed();
  publicationReply(f, (review) => ({
    ...review,
    assessments: { ...ASSESSMENTS, code: "First accepted review" },
  }));
  assert.equal(writeBody(f).status, 0);
  const replacement = { ...launchRecord(worktreeOf(f)), reviews: [] };
  const result = replaceAfterPreparation(f, "body", replacement);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(String(outputOf(result).body), /First accepted review/);
  assert.deepEqual(launchRecord(worktreeOf(f)), replacement);
  assertStopped(writeBody(f), "not-accepted");
});

test("optional findings never trigger issue filing, including on retries", () => {
  const f = committed(null, {
    ...CLEAN,
    self: { reply: shaped("self-1", [SELF_OPTIONAL]) },
  });
  fakePublishGh(f);
  assert.equal(publish(f).status, 0);
  assertStopped(publish(f), "already-published");
  assert.equal(published(f).status, 0);
  for (const call of ["search", "issue-list", "issue-create"] as const)
    assert.deepEqual(ghCallsOf(f, call), []);
  assert.ok(!("filed" in launchRecord(worktreeOf(f))));
});

test("a lost create response can be reconciled without creating a second draft", () => {
  const f = committed();
  fakePublishGh(f, { failCreate: [1], createdOnFail: true });
  assertStopped(publish(f), "pr-create-failed");
  assertStopped(publish(f), "branch-pr-exists");
  assert.equal(ghCallsOf(f, "create").length, 1);
  assertSucceeded(published(f));
  assert.equal(publicationCount(f), 1);
});
