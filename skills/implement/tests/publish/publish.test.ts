import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  type PublishGh,
  fakePublishGh,
  ghCallsOf,
  pullReads,
  onOrigin,
  originBranchOf,
  publish,
} from "./_fixture.ts";
import {
  ASSET_A,
  acceptedWithChanges,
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
  publicationOf,
  published,
  publishedOnce,
  rejected,
  remotesOf,
  replaceAfterPreparation,
  review,
  publicationReply,
  run,
  rewriteLaunch,
  sha256,
  stacked,
  twoMedia,
  withMedia,
  worktreeOf,
  interceptGit,
  reused,
  useLaunchFixture,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

const OTHER_SHA = "0".repeat(40);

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

test("publish opens the pull request into launch.json's base_branch, and recovery confirms the same base branch", () => {
  const f = committed();
  rewriteLaunch(f, (stored) => ({ ...stored, base_branch: "develop" }));
  fakePublishGh(f);
  const out = succeeded(f);
  assert.equal(out.base_branch, "develop");
  const [{ args }] = ghCallsOf(f, "create");
  assert.deepEqual(flagsOf(args, "--base"), ["develop"]);
  assert.equal(assertSucceeded(published(f)).base_branch, "develop");
  const publication = publicationOf(f);
  assert.equal(publication.number, out.number);
});

test("publish on a committed accepted worktree pushes the commit to the branch, opens one regular pull request, records the publication, and prints the published fields with pushed and created", () => {
  const f = committed();
  fakePublishGh(f);
  const commit = headOf(f);
  const out = succeeded(f);
  assert.equal(originBranchOf(f), commit);
  const creates = ghCallsOf(f, "create");
  assert.equal(creates.length, 1);
  const { args } = creates[0];
  assert.ok(!args.includes("--draft"));
  assert.equal(flagsOf(args, "--repo")[0], "owner/repo");
  assert.equal(flagsOf(args, "--base")[0], "main");
  assert.equal(flagsOf(args, "--head")[0], BRANCH);
  assert.equal(flagsOf(args, "--title")[0], `${FEATURE_TITLE} (#${ISSUE})`);
  assert.equal(flagsOf(args, "--body-file")[0], "-");
  assert.deepEqual(ghCallsOf(f, "edit"), []);
  const publication = publicationOf(f);
  assert.equal(publication.commit, commit);
  assert.equal(publication.body_digest, sha256(creates[0].body!));
  assertPublication(
    f,
    out,
    "publish",
    commit,
    launchRecord(worktreeOf(f)).base,
    {
      number: 9,
      url: PR_URL,
      body_digest: publication.body_digest,
      at: publication.at,
    },
    { pushed: true, created: true, attached: false },
  );
  assertUnlocked(f);
});

for (const call of ["repo", "pulls"] as const) {
  test(`publish keeps the reviewed commit when HEAD moves during the ${call} lookup`, () => {
    const f = committed();
    const commit = headOf(f);
    fakePublishGh(f, {
      during: {
        call,
        index: 1,
        shell:
          "echo later >> later.md && git add later.md && git commit -q -m later",
      },
    });
    const out = succeeded(f);
    assert.notEqual(headOf(f), commit);
    assert.equal(originBranchOf(f), commit);
    assert.equal(publicationOf(f).commit, commit);
    assert.equal(out.commit, commit);
  });
}

test("body uses the reviewed commit and media when HEAD moves during Issue lookup", () => {
  const f = withMedia();
  const commit = headOf(f);
  fakePublishGh(f, {
    during: {
      call: "issue",
      index: 1,
      shell:
        'mkdir -p capture-media && cp "$LOGS/shot.png" capture-media/extra.png && git add capture-media/extra.png && git commit -q -m extra',
    },
  });
  const out = assertSucceeded(
    run(f, { action: "body", worktree: worktreeOf(f) }),
  );
  assert.notEqual(headOf(f), commit);
  assert.equal(out.commit, commit);
  assert.deepEqual(out.media, [LIST]);
});

test("a read-only account can request publication instructions but cannot publish", () => {
  const f = committed();
  fakePublishGh(f, { repo: { ...REPO_REPLY, viewerPermission: "READ" } });
  const request = assertSucceeded(
    run(f, { action: "body", worktree: worktreeOf(f) }),
  );
  assert.equal(request.commit, headOf(f));
  const id = (request.next as { args: string[] }).args[3];
  const denied = assertStopped(publish(f, {}, id), "no-permission");
  assert.match(String(denied.detail), /READ, which cannot push/);
  assert.equal(originBranchOf(f), null);
  assert.deepEqual(ghCallsOf(f, "create"), []);
});

test("failed publication checks leave the remote branch and PR untouched", () => {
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
        fakePublishGh(f, {
          repo: { ...REPO_REPLY, viewerPermission: undefined },
        }),
    ],
    ["already-published", publishedOnce, {}, () => {}],
  ];
  for (const [reason, arrange, env, change] of cases) {
    const f = arrange();
    fakePublishGh(f);
    change(f);
    const before = launchRecord(worktreeOf(f)).publication;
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
    assert.deepEqual(launchRecord(worktreeOf(f)).publication, before, reason);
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
  assert.equal(publicationOf(f), undefined);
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
  assert.equal(publicationOf(f), undefined);
  const again = succeeded(f);
  assert.equal(again.pushed, false);
  assert.equal(again.created, true);
  assert.equal(ghCallsOf(f, "create").length, 2);
  assert.ok(publicationOf(f));
});

test("publish stops with pr-create-failed when gh pr create prints no pull request URL", () => {
  const f = committed();
  fakePublishGh(f, { createStdout: "created\n" });
  const out = assertStopped(publish(f), "pr-create-failed");
  assert.equal(
    out.detail,
    "Expected a PR URL for owner/repo with a positive safe integer from gh pr create: created",
  );
  assert.equal(publicationOf(f), undefined);
});

test("a new PR must match the create URL before attachment and again before recording", () => {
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
    [{ pulls: ["live", []] }, "pulls-unreadable", 0],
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
    assertStopped(publish(f), reason);
    assert.equal(ghCallsOf(f, "edit").length, edits);
    assert.equal(publicationOf(f), undefined);
  }
});

test("publish preserves an edited PR and its branch when the stored body digest is missing", () => {
  const { f, published } = stacked();
  fakePublishGh(f);
  onOrigin(f, published, { number: 9, body: "someone else's edit" });
  rewriteLaunch(f, (stored) => ({
    ...stored,
    publication: { ...publicationOf(f), body_digest: undefined },
  }));
  const before = publicationOf(f);
  const result = publish(f);
  assert.equal(originBranchOf(f), published);
  assert.deepEqual(ghCallsOf(f, "edit"), []);
  assert.deepEqual(publicationOf(f), before);
  assertStopped(result, "publications-unreadable");
});

for (const pushed of [false, true])
  test(`a human edit before gh pr edit stops the update (already pushed: ${pushed})`, () => {
    const { f, published } = stacked();
    fakePublishGh(f, { pulls: ["live", { live: { body: "human edit" } }] });
    onOrigin(f, pushed ? headOf(f) : published, {
      number: 9,
      body: String(builtBodyAt(f, published)),
    });
    const before = publicationOf(f);
    assertStopped(publish(f), "body-changed");
    assert.equal(originBranchOf(f), headOf(f));
    assert.deepEqual(ghCallsOf(f, "edit"), []);
    assert.deepEqual(publicationOf(f), before);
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
  assert.equal(pullReads(f), 3);
  assert.equal(out.created, false);
  assert.equal(out.attached, false);
  assert.ok(publicationOf(f));
  assert.equal(publicationOf(f).commit, headOf(f));
});

test("publish on a stacked commit already pushed stops with body-changed and edits nothing when the body matches neither the recorded digest nor the new body", () => {
  const f = stackedAndPushed(() => "someone rewrote the body\n");
  const before = launchRecord(worktreeOf(f)).publication_digest;
  f.submission = { body: "Replacement text" };
  const out = assertStopped(publish(f), "body-changed", "ask");
  assert.deepEqual(launchRecord(worktreeOf(f)).publication_digest, before);
  assert.equal(
    out.detail,
    `The body of the pull request ${PR_URL} changed after launch.ts recorded it. launch.ts does not overwrite a change someone else made. A human decides how to keep it.`,
  );
  assert.deepEqual(ghCallsOf(f, "edit"), []);
  assert.ok(publicationOf(f));
});

test("publish on a stacked commit already pushed edits the pull request once without pushing when the body has the recorded digest", () => {
  const f = stackedAndPushed((g) =>
    String(builtBodyAt(g, String(publicationOf(g).commit))),
  );
  const out = succeeded(f);
  assert.equal(ghCallsOf(f, "edit").length, 1);
  assert.equal(out.pushed, false);
  assert.equal(out.created, false);
  assert.ok(publicationOf(f));
});

test("publish on a stacked commit already pushed stops with pr-mismatch when the pull request is a draft", () => {
  const { f } = stacked();
  fakePublishGh(f, { pulls: ["live", { live: { draft: true } }] });
  onOrigin(f, headOf(f), {
    number: 9,
    body: String(builtBodyAt(f, String(publicationOf(f).commit))),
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
  assert.equal(publicationOf(f).body_digest, sha256(bothAttached(built)));
  assert.equal(out.body_digest, sha256(bothAttached(built)));
});

const mediaStackedAndPushed = reused((): Fixture => {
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
  assert.ok(publicationOf(f));
});

test("publish on a media commit already pushed edits nothing when the pull request body already has every media attached", () => {
  const f = mediaStackedAndPushed();
  const attached = imageAttached(
    bodyText(f),
    "capture-media/list.png",
    ASSET_A,
  );
  onOrigin(f, headOf(f), { number: 9, body: attached });
  const reads = pullReads(f);
  const out = succeeded(f);
  assert.equal(ghCallsOf(f, "edit").length, 1);
  assert.equal(out.pushed, false);
  assert.equal(out.attached, false);
  assert.equal(pullReads(f) - reads, 1);
  assert.equal(publicationOf(f).body_digest, sha256(attached));
});

test("an update with unresolved media stops without resending attachments", () => {
  const f = mediaStackedAndPushed();
  onOrigin(f, headOf(f), { number: 9, body: bodyText(f) });
  const before = publicationOf(f);
  assertStopped(publish(f), "media-unattached", "ask");
  assert.equal(ghCallsOf(f, "edit").length, 1);
  assert.deepEqual(publicationOf(f), before);
});

test("a partially uploaded update reports the missing attachment without re-sending any files", () => {
  const f = twoMedia();
  fakePublishGh(f);
  succeeded(f);
  addNotes(f);
  onOrigin(f, headOf(f), {
    number: 9,
    body: imageAttached(bodyText(f), LIST, ASSET_A),
  });
  const out = assertStopped(publish(f), "media-unattached", "ask");
  assert.ok(String(out.detail).includes(CLIP));
  assert.ok(!String(out.detail).includes(LIST));
  assert.equal(ghCallsOf(f, "edit").length, 1);
  assert.ok(publicationOf(f));
});

test("failed attachment leaves the PR unrecorded until recovery confirms the uploaded media without resending", () => {
  const f = twoMedia();
  fakePublishGh(f, { failEdit: [1] });
  const out = assertStopped(publish(f), "pr-edit-failed", "verify");
  assert.deepEqual(out.next, {
    action: "verify",
    condition: "published-pr",
    pull: 9,
    args: ["resume", worktreeOf(f), "--recover", "published"],
  });
  assert.equal(out.detail, "gh pr edit exited 1: gh edit failed on purpose");
  assert.equal(publicationOf(f), undefined);
  assertStopped(publish(f), "branch-pr-exists");
  assertStopped(published(f), "media-unattached");
  assert.equal(publicationOf(f), undefined);

  const sent = ghCallsOf(f, "create")[0].body;
  assert.ok(sent);
  const body = bothAttached(sent);
  onOrigin(f, headOf(f), { number: 9, body });
  assertSucceeded(published(f));
  assert.ok(publicationOf(f));
  assert.equal(publicationOf(f).body_digest, sha256(body));
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.equal(ghCallsOf(f, "edit").length, 1);
  assert.deepEqual(ghCallsOf(f, "ready"), []);
});

test("publish attaches the reviewed bytes when the image changes during repository lookup", () => {
  const f = withMedia();
  fakePublishGh(f, {
    during: {
      call: "repo",
      index: 1,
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
      call: "pulls",
      index: 1,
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

test("an Issue changed or unreadable during PR selection stops publication before push", () => {
  const cases: [string, string][] = [
    ["requirements-changed", JSON.stringify(CHANGED_BODY)],
    ["issue-unreadable", "{}"],
  ];
  for (const [reason, reply] of cases) {
    const f = committed();
    writeFileSync(join(f.logs, "next-issue.json"), reply);
    fakePublishGh(f, {
      during: {
        call: "pulls",
        index: 1,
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
    assert.equal(publicationOf(f), undefined, label);
  }
});

test("publish records the digest and preserves quoted references and normalizes NUL escapes in the PR body", () => {
  const f = committed();
  publicationReply(f, (independent) => ({
    ...independent,
    body: "keeps \\u0000list as is\n\nsee `someone#7` and `a/#7` for `@someone@other`",
  }));
  fakePublishGh(f);
  const out = succeeded(f);
  const publication = publicationOf(f);
  assert.equal(out.body_digest, publication.body_digest);
  const body = ghCallsOf(f, "create")[0].body!;
  assert.ok(body.includes("keeps \\^@list as is"));
  assert.ok(
    body.includes("see `someone#7` and `a/#7` for `@someone@other`"),
    body,
  );
});

test("the submitted Markdown is validated before any push or attachment", () => {
  for (const first of [true, false]) {
    const f = first ? twoMedia() : stackedOnOrigin().f;
    if (first) fakePublishGh(f);
    const before = originBranchOf(f);
    publicationReply(f, () => ({ body: "@someone" }));
    assertStopped(publish(f), "publication-body-required");
    assert.equal(originBranchOf(f), before);
    assert.deepEqual(ghCallsOf(f, "create"), []);
    assert.deepEqual(ghCallsOf(f, "edit"), []);
    publicationReply(f, () => ({ body: "Unverified on Windows" }));
    assertSucceeded(publish(f));
    assert.match(String(ghCallsOf(f, "edit")[0].body), /Unverified on Windows/);
    assert.equal(originBranchOf(f), headOf(f));
  }
});

test("a publication request cannot be replayed after recording the same commit", () => {
  const f = committed();
  fakePublishGh(f);
  const { next } = assertSucceeded(
    run(f, { action: "body", worktree: worktreeOf(f) }),
  );
  const id = (next as { args: string[] }).args[3];
  assertSucceeded(publish(f, {}, id));
  assertStopped(publish(f, {}, id), "confirmation-mismatch");
  assertStopped(publish(f), "already-published");
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.equal(ghCallsOf(f, "edit").length, 0);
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
  assert.equal(assertSucceeded(publish(f)).body_digest, digest);
  assert.deepEqual(publicationOf(f).body_digest, digest);
  assert.equal(outputOf(published(f)).body_digest, digest);
  assert.ok(publicationOf(f));
});

test("a changed review invalidates the publication request before sending", () => {
  const f = committed();
  publicationReply(f, (review) => ({
    ...review,
    body: "First accepted review",
  }));
  assert.equal(writeBody(f).status, 0);
  const replacement = { ...launchRecord(worktreeOf(f)), reviews: [] };
  const result = replaceAfterPreparation(f, "body", replacement);
  assert.equal(assertSucceeded(result).body, undefined);
  assert.equal(
    (outputOf(result).next as { args: string[] }).args[2],
    "--publish",
  );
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
  assertSucceeded(published(f));
  for (const call of ["search", "issue-list", "issue-create"] as const)
    assert.deepEqual(ghCallsOf(f, call), []);
  assert.ok(!("filed" in launchRecord(worktreeOf(f))));
});

test("a lost create response requires explicit read-only confirmation without creating a second PR", () => {
  const f = acceptedWithChanges();
  const stored = () => launchRecord(worktreeOf(f)).publication_digest;
  assert.equal(stored(), undefined);
  fakePublishGh(f, { failCreate: [1], createdOnFail: true });
  assertStopped(publish(f), "pr-create-failed");
  assert.match(String(stored()), /^[0-9a-f]{64}$/);
  assertStopped(publish(f), "branch-pr-exists", "verify");
  assert.equal(publicationOf(f), undefined);
  const recovered = assertSucceeded(published(f));
  assert.equal(recovered.action, "published");
  assert.equal(recovered.number, 9);
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.equal(ghCallsOf(f, "edit").length, 0);
  assertSucceeded(published(f));
  assert.ok(publicationOf(f));
});

test("an unreadable closing Issue after creation leaves the PR for read-only recovery", () => {
  const f = committed();
  fakePublishGh(f, { view: { stdout: "bad json" } });
  assertStopped(publish(f), "pulls-unreadable", "verify");
  assert.equal(publicationOf(f), undefined);
  assert.equal(ghCallsOf(f, "create").length, 1);
  fakePublishGh(f, {
    repo: { ...REPO_REPLY, viewerPermission: "READ" },
    pr: { number: 9, body: String(ghCallsOf(f, "create")[0].body) },
  });
  assertSucceeded(published(f));
  assert.ok(publicationOf(f));
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.deepEqual(ghCallsOf(f, "edit"), []);
});
