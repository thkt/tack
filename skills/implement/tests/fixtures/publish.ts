import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  PNG,
  reportMedia,
  WRITE_PNG,
  fakeCapture,
  planCapture,
  capturing,
  capturedAndReviewed,
} from "./capture.ts";
import {
  git,
  ISSUE,
  ISSUE_REPLY,
  REPO_REPLY,
  sha256,
  type Fixture,
  replayFixture,
  reused,
  fixture,
  fakeGh,
  run,
  outputOf,
  assertSucceeded,
  assertStopped,
  worktreeOf,
  review,
  finalize,
  acceptAndFinalize,
  agree,
  launchPathOf,
  launchRecord,
  type Step,
  CLEAN,
  fakeReviewer,
  implemented,
  rewriteLaunch,
  lastReview,
  CHANGED_BODY,
  launchFile,
  headOf,
  commitChange,
  verifiedWork,
} from "./launcher.ts";

export const PUBLISHED = { body: "## Change\n\nFix the limit." };

export function hideCommitChange(worktree: string) {
  const path = join(worktree, "README.md");
  const reviewed = readFileSync(path);
  writeFileSync(path, "unreviewed\n");
  git(worktree, "commit", "--amend", "--no-edit", "--", "README.md");
  git(worktree, "update-index", "--assume-unchanged", "README.md");
  writeFileSync(path, reviewed);
  return { path, reviewed };
}

export function agreedAfterChange(
  arrange: () => Fixture = implemented,
): Fixture {
  const f = arrange();
  const last = publicationOf(f);
  const pulls = last ? [pullWithHead(f, String(last.commit))] : [];
  fakeGh(f, CHANGED_BODY, REPO_REPLY, { pulls: JSON.stringify(pulls) });
  assertSucceeded(agree(f));
  return f;
}

export const BRANCH = `feat/${ISSUE}`;

export const publishable = (f: Fixture, env: Record<string, string> = {}) =>
  run(f, { action: "publishable", worktree: worktreeOf(f) }, env);

export const acceptedWithChanges = reused(
  (
    config: Record<string, unknown> | null = null,
    plan: Record<string, Step> = CLEAN,
  ): Fixture => {
    const edit = "echo changed >> README.md\necho new > NEW.md\n";
    const f = config === null ? implemented(edit) : implemented(edit, config);
    fakeReviewer(f, plan);
    assertSucceeded(review(f));
    assert.equal(lastReview(f).verdict, "accepted");
    assertSucceeded(finalize(f));
    return f;
  },
);

export const committed = reused(
  (...args: Parameters<typeof acceptedWithChanges>) => {
    const f = acceptedWithChanges(...args);
    bodyText(f);
    return f;
  },
);

export const PR_URL = "https://github.com/owner/repo/pull/9";

export const mismatchDetail = (names: string): string =>
  `The pull request ${PR_URL} differs from what launch.ts confirmed before the push: ${names}.`;

export const publicationStop =
  (action: "publishable" | "published") =>
  (f: Fixture, reason: string, next?: string) => {
    const before = launchFile(f);
    const out = assertStopped(
      run(f, { action, worktree: worktreeOf(f) }),
      reason,
      next,
    );
    assert.equal(out.action, action);
    assert.equal(launchFile(f), before, reason);
    return out;
  };

export function assertPublication(
  f: Fixture,
  out: Record<string, unknown>,
  action: "publishable" | "published" | "publish",
  commit: string,
  base: unknown,
  pull: Record<string, unknown> = {},
  delivery: Record<string, boolean> = {},
) {
  const expected = {
    action,
    ok: true,
    issue: ISSUE,
    repository: "owner/repo",
    remote: "origin",
    base_branch: "main",
    branch: BRANCH,
    base,
    commit,
    tree: lastReview(f).tree,
    actor: "launch-test",
    ...pull,
    launch_file: launchPathOf(f),
    ...delivery,
  };
  const { next, ...fields } = out;
  assert.deepEqual(Object.entries(fields), Object.entries(expected));
  assert.deepEqual(
    next,
    action === "publishable"
      ? undefined
      : {
          action: "resume",
          condition: "publication-sent",
          args: [
            "resume",
            worktreeOf(f),
            "--verify",
            `${String(pull.number)}@${commit}`,
          ],
        },
  );
}

function builtBody(f: Fixture): string {
  const text = bodyText(f);
  f.builtBodies = new Map(f.builtBodies).set(headOf(f), text);
  return text;
}

export const builtBodyAt = (f: Fixture, sha: string): string | undefined =>
  f.builtBodies?.get(sha);

export const matchingPull = (
  f: Fixture,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  number: 9,
  html_url: PR_URL,
  state: "open",
  draft: false,
  user: { login: "launch-test" },
  ...("head" in extra
    ? {}
    : {
        head: {
          ref: BRANCH,
          sha: headOf(f),
          repo: { full_name: "owner/repo" },
        },
      }),
  base: { ref: "main", repo: { full_name: "owner/repo" } },
  ...("body" in extra ? {} : { body: builtBody(f) }),
  ...extra,
});

export const withPulls = (f: Fixture, pulls: unknown): void =>
  fakeGh(
    f,
    {
      ...ISSUE_REPLY,
      closingIssuesReferences: [
        {
          number: ISSUE,
          repository: { owner: { login: "owner" }, name: "repo" },
        },
      ],
    },
    REPO_REPLY,
    { pulls: JSON.stringify(pulls) },
  );

export const unrecordedPull = reused((): Fixture => {
  const f = committed();
  withPulls(f, [matchingPull(f)]);
  return f;
});

export const published = (f: Fixture, env: Record<string, string> = {}) =>
  run(f, { action: "published", worktree: worktreeOf(f) }, env);

export const PULL_UNREADABLE_DETAIL = `gh listed an open pull request for the branch ${BRANCH} that lacks a positive safe integer number or a non-empty html_url.`;

export const publishedOnce = reused((): Fixture => {
  const f = unrecordedPull();
  assertSucceeded(published(f));
  return f;
});

export const publicationOf = (f: Fixture) =>
  launchRecord(worktreeOf(f)).publication as Record<string, unknown>;

export function reviewedEdit(f: Fixture, text: string): void {
  writeFileSync(join(worktreeOf(f), "README.md"), text);
  commitChange(f);
  fakeReviewer(f, CLEAN);
  assertSucceeded(review(f));
  assert.equal(lastReview(f).verdict, "accepted");
}

const stackedCopy = reused(() => {
  const f = publishedOnce();
  reviewedEdit(f, "stacked change\n");
  return f;
});

export function stacked() {
  const f = stackedCopy();
  return { f, published: headOf(f, "HEAD^") };
}

export const pullWithHead = (
  f: Fixture,
  sha: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> =>
  matchingPull(f, {
    head: { ref: BRANCH, sha, repo: { full_name: "owner/repo" } },
    body: builtBodyAt(f, sha),
    ...extra,
  });

export const submitBody = (
  f: Fixture,
  request: Record<string, unknown>,
  value: unknown = PUBLISHED,
) =>
  run(f, (request.next as { args: string[] }).args, {}, JSON.stringify(value));

export function writeBody(
  f: Fixture,
  worktree = worktreeOf(f),
  env: Record<string, string> = {},
) {
  const request = run(f, { action: "body", worktree }, env);
  if (request.status !== 0) return request;
  const { next } = outputOf(request);
  const id = (next as { args: string[] }).args[3];
  return run(
    f,
    {
      action: "body",
      worktree,
      submission: { id, input: JSON.stringify(f.submission ?? PUBLISHED) },
    },
    env,
  );
}

interface ExpectedBody {
  media?: readonly string[];
  commit: string;
  code?: string;
}

export const expectedBody = ({
  commit,
  media = [],
  code = "## Change\n\nFix the limit.",
}: ExpectedBody): string =>
  `${[
    "Closes #42",
    code,
    `Reviewed commit: ${commit}`,
    ...(media.length
      ? [
          "## Media",
          ...media.flatMap((path) => [`\`${path}\``, `![${path}](${path})`]),
        ]
      : []),
  ].join("\n\n")}\n`;

export function bodyText(f: Fixture, env: Record<string, string> = {}): string {
  const { commit, body, body_digest } = assertSucceeded(
    writeBody(f, worktreeOf(f), env),
  );
  assert.equal(commit, headOf(f));
  assert.ok(typeof body === "string");
  assert.equal(body_digest, sha256(body));
  return body;
}

export function publicationReply(
  f: Fixture,
  change: (fields: Record<string, unknown>) => Record<string, unknown>,
): void {
  f.submission = change(PUBLISHED);
  rewriteLaunch(f, ({ publication_digest: _, ...stored }) => stored);
}

const WRITE_PNG_AND_WEBM = `cp "$LOGS/shot.png" "$last/list.png"\ncp "$LOGS/clip.webm" "$last/clip.webm"\n${reportMedia("list.png", "clip.webm")}`;

export const ASSET_A =
  "https://github.com/user-attachments/assets/0123abcd-4567-89ab-cdef-0123456789ab";

export const ASSET_B =
  "https://github.com/user-attachments/assets/fedcba98-7654-3210-fedc-ba9876543210";

export const imageAttached = (
  text: string,
  path: string,
  asset: string,
): string => text.replaceAll(`![${path}](${path})`, `![${path}](${asset})`);

export const videoAttached = (
  text: string,
  path: string,
  asset: string,
): string => text.replaceAll(`![${path}](${path})`, asset);

export const withMedia = reused((body?: string): Fixture => {
  const f = capturing(body);
  writeFileSync(join(f.logs, "clip.webm"), "clip");
  capturedAndReviewed(f);
  return f;
});

export const twoMedia = (): Fixture => withMedia(WRITE_PNG_AND_WEBM);

export const CLIP = "capture-media/clip.webm";

export const LIST = "capture-media/list.png";

export const bothAttached = (text: string): string =>
  videoAttached(imageAttached(text, LIST, ASSET_A), CLIP, ASSET_B);

export const verifiedCommit = replayFixture((media: boolean = false) => {
  const f = verifiedWork(fixture(), media);
  if (media) {
    writeFileSync(join(f.logs, "shot.png"), PNG);
    planCapture(f);
    fakeCapture(f, WRITE_PNG);
    capturedAndReviewed(f);
  } else {
    assertSucceeded(acceptAndFinalize(f));
  }
  bodyText(f);
  return f;
});
