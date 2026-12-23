/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { panelContext } from "../scripts/decisions.ts";
import { fakePublishGh, ghCallsOf, onOrigin } from "./_publish-fixture.ts";
import {
  ASSET_A,
  fakeRounds,
  CLEAN_REVIEWS,
  ranOk,
  actionsOf,
  run,
  ASSET_B,
  BRANCH,
  CLIP,
  type Fixture,
  LIST,
  PNG,
  captureAt,
  git,
  reused,
  review,
  PR_URL,
  mismatchDetail,
  SCREEN,
  assertStopped,
  bodyText,
  bothAttached,
  capturedAndReviewed,
  capturing,
  commitAll,
  committed,
  expectedBody,
  fakeCapture,
  headOf,
  imageAttached,
  launchRecord,
  matchingPull,
  assertSucceeded,
  outputOf,
  commitChange,
  publishable,
  published,
  publishedOnce,
  planCapture,
  WRITE_PNG,
  publicationsOf,
  rewriteLaunch,
  publicationReply,
  sha256,
  twoMedia,
  videoAttached,
  withMedia,
  withPulls,
  worktreeOf,
  writeBody,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

const WRITE_TWO_PNGS =
  'cp "$LOGS/shot.png" "$last/list.png"\ncp "$LOGS/shot.png" "$last/more.png"\nexit 0\n';

function bodyOut(f: Fixture): Record<string, unknown> {
  return assertSucceeded(writeBody(f));
}

for (const [build, media] of [
  [withMedia, [LIST]],
  [twoMedia, [CLIP, LIST]],
] as const) {
  test(`body and its ordered media list agree for ${media.join(", ")}`, () => {
    const f = build();
    const commit = headOf(f);
    const out = bodyOut(f);
    assert.equal(out.commit, commit);
    assert.deepEqual(out.media, media);
    assert.equal(out.body, expectedBody({ commit, media }));
  });
}

test("pre-existing product media are left untouched and not attached", () => {
  const f = capturing();
  mkdirSync(join(worktreeOf(f), "capture-media"));
  writeFileSync(join(worktreeOf(f), "capture-media", "old.png"), "old\n");
  commitAll(f, "base media");
  rewriteLaunch(f, (stored) => ({ ...stored, base: headOf(f) }));
  writeFileSync(join(worktreeOf(f), SCREEN), "changed screen\n");
  commitChange(f);
  capturedAndReviewed(f);
  assert.ok(existsSync(join(worktreeOf(f), "capture-media", "old.png")));
  assert.deepEqual(bodyOut(f).media, [LIST]);
});

const publishedWithMedia = reused("publishedWithMedia", () => {
  const f = withMedia();
  const attached = imageAttached(bodyText(f), LIST, ASSET_A);
  withPulls(f, [matchingPull(f, { body: attached })]);
  const result = published(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return f;
});

function draftWithBody(f: Fixture, body: string) {
  fakePublishGh(f);
  onOrigin(f, headOf(f), { number: 9, body });
  const env = { PLAYWRIGHT_BROWSERS_PATH: join(f.logs, "no-browser") };
  return (mediaChecked?: string) =>
    run(f, { action: "ready", worktree: worktreeOf(f), mediaChecked }, env);
}

test("ready refuses an older PR without the capture reviewed on the same commit", () => {
  const f = publishedOnce();
  const commit = headOf(f);
  const body = bodyText(f);
  writeFileSync(join(f.logs, "shot.png"), PNG);
  planCapture(f);
  fakeCapture(f, WRITE_PNG);
  capturedAndReviewed(f);
  assert.equal(headOf(f), commit);
  assert.deepEqual(bodyOut(f).media, [LIST]);
  const ready = draftWithBody(f, body);
  assertStopped(ready(), "media-mismatch", "ask");
  assert.deepEqual(ghCallsOf(f, "ready"), []);
});

test("a manual media confirmation does not carry over to a new shot with the same name", () => {
  const f = publishedWithMedia();
  const body = imageAttached(bodyText(f), LIST, ASSET_A);
  const ready = draftWithBody(f, body);
  const stopped = assertStopped(ready(), "media-unverified");
  planCapture(f, "export default async () => {}");
  writeFileSync(
    join(f.logs, "shot.png"),
    Buffer.concat([PNG, Buffer.from("new")]),
  );
  capturedAndReviewed(f);
  assertStopped(ready(String(stopped.confirmation)), "no-assessments");
  bodyText(f);
  assertStopped(
    ready(String(stopped.confirmation)),
    "media-confirmation-mismatch",
  );
  assert.deepEqual(ghCallsOf(f, "ready"), []);
});

test("a Media heading in a handoff does not require a browser", () => {
  const f = committed();
  publicationReply(f, (review) => ({
    ...review,
    handoff: ["Check these headings\n## Media\nwhen writing docs"],
  }));
  const body = bodyText(f);
  assert.ok(body.includes("\n## Media\n"));
  withPulls(f, [matchingPull(f, { body })]);
  assert.equal(published(f).status, 0);
  const ready = draftWithBody(f, body);
  assert.equal(outputOf(ready()).switched, true);
});

test("ready keeps media drafts blocked until the exact published body is checked", () => {
  const f = publishedWithMedia();
  const body = imageAttached(bodyText(f), LIST, ASSET_A);
  const ready = draftWithBody(f, body);
  assertStopped(ready(sha256(body)), "media-confirmation-mismatch");
  const stopped = assertStopped(ready(), "media-unverified", "verify");
  assert.equal(stopped.commit, headOf(f));
  assert.equal(stopped.url, PR_URL);
  assertStopped(ready(sha256(body + "old")), "media-confirmation-mismatch");
  assert.equal(
    run(f, [
      "resume",
      worktreeOf(f),
      "--verify",
      "a".repeat(64),
      "--media-checked",
      "",
    ]).status,
    2,
  );
  assert.deepEqual(ghCallsOf(f, "ready"), []);
  assert.equal(outputOf(ready(String(stopped.confirmation))).switched, true);
});

test("on a stacked commit, body lists every media added from the base to HEAD in filename order", () => {
  const f = publishedWithMedia();
  writeFileSync(join(worktreeOf(f), SCREEN), "changed after publishing\n");
  commitChange(f);
  fakeCapture(f, WRITE_TWO_PNGS);
  capturedAndReviewed(f);
  const out = bodyOut(f);
  assert.deepEqual(out.media, [LIST, "capture-media/more.png"]);
});

test("with a media path that has a space, body and published stop with media-path-unsupported, and no body is returned", () => {
  const f = withMedia('cp "$LOGS/shot.png" "$last/my shot.png"\nexit 0\n');
  const detail =
    'The media path "capture-media/my shot.png" has a character that launch.ts does not write into a pull request body.';
  const stopped = assertStopped(writeBody(f), "media-path-unsupported");
  assert.equal(stopped.detail, detail);
  assert.ok(!("body" in stopped));
  withPulls(f, [matchingPull(f, { body: "anything\n" })]);
  assert.equal(
    assertStopped(published(f), "media-path-unsupported").detail,
    detail,
  );
});

test("published succeeds when the body has the image and the video attached, and records the SHA-256 of the pull request body on stdout and in launch.json", () => {
  const f = twoMedia();
  const built = bodyText(f);
  const body = bothAttached(built);
  withPulls(f, [matchingPull(f, { body })]);
  const result = published(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(outputOf(result).body_digest, sha256(body));
  assert.notEqual(sha256(body), sha256(built));
  assert.equal(publicationsOf(f)[0].body_digest, sha256(body));
});

test("published stops with media-unattached naming the media still relative and every media, and adds no publication", () => {
  const f = twoMedia();
  const built = bodyText(f);
  const detailOf = (paths: string) =>
    `The body of ${PR_URL} still holds the relative reference of ${paths}. Confirm the PR and reviewed media with a human before retrying.`;
  const cases: [string, string, string][] = [
    ["none attached", built, `${CLIP}, ${LIST}`],
    ["only the image attached", imageAttached(built, LIST, ASSET_A), CLIP],
  ];
  for (const [label, body, paths] of cases) {
    withPulls(f, [matchingPull(f, { body })]);
    assert.equal(
      assertStopped(published(f), "media-unattached", "ask").detail,
      detailOf(paths),
      label,
    );
    assert.equal(launchRecord(worktreeOf(f)).publications, undefined, label);
  }
});

test("published names invalid media bodies last in the mismatched fields", () => {
  const f = twoMedia();
  const built = bodyText(f);
  const upper = `${ASSET_A.slice(0, -2)}AB`;
  const bodies: [string, unknown][] = [
    [
      "upper-case asset id",
      videoAttached(imageAttached(built, LIST, upper), CLIP, ASSET_B),
    ],
    [
      "image in the video form",
      videoAttached(videoAttached(built, LIST, ASSET_A), CLIP, ASSET_B),
    ],
    ["one more character", `${bothAttached(built)}x`],
    ["null", null],
  ];
  for (const [label, body] of bodies) {
    withPulls(f, [matchingPull(f, { body })]);
    assert.equal(
      assertStopped(published(f), "pr-mismatch").detail,
      mismatchDetail("body"),
      label,
    );
  }
  withPulls(f, [
    matchingPull(f, { draft: false, body: `${bothAttached(built)}x` }),
  ]);
  assert.equal(
    assertStopped(published(f), "pr-mismatch").detail,
    mismatchDetail("draft, body"),
  );
});

test("publishable on a stacked commit compares the pull request body with the digest of the body after attaching", () => {
  const f = publishedWithMedia();
  const [publication] = publicationsOf(f);
  const first = String(publication.commit);
  const attached = imageAttached(bodyText(f), LIST, ASSET_A);
  assert.equal(publication.body_digest, sha256(attached));
  writeFileSync(join(worktreeOf(f), "notes.md"), "notes\n");
  commitChange(f);
  capturedAndReviewed(f);
  const pullAt = (body: string) =>
    matchingPull(f, {
      head: { ref: BRANCH, sha: first, repo: { full_name: "owner/repo" } },
      body,
    });
  withPulls(f, [pullAt(attached)]);
  const result = publishable(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  withPulls(f, [pullAt(`${attached}x`)]);
  assertStopped(publishable(f), "body-changed");
});

test("changing a reviewed image outside Git stops body generation", () => {
  const f = withMedia();
  const [capture] = launchRecord(worktreeOf(f)).captures as {
    output: string;
  }[];
  writeFileSync(
    join(capture.output, "list.png"),
    Buffer.concat([PNG, Buffer.from("changed")]),
  );
  assertStopped(writeBody(f), "invalid-capture");
  assert.equal(outputOf(captureAt(f)).n, 2);
  assertStopped(writeBody(f), "not-accepted");
});

test("committed media cannot replace a reviewed capture", () => {
  const f = committed();
  const root = worktreeOf(f);
  mkdirSync(join(root, "capture-media"));
  writeFileSync(join(root, LIST), PNG);
  commitChange(f);
  const installed = git(root, "rev-parse", "HEAD^{tree}");
  rewriteLaunch(f, (stored) => ({
    ...stored,
    captures: [{ n: 1, outcome: "passed", installed }],
  }));
  assertStopped(review(f), "not-captured");
  assertStopped(writeBody(f), "not-accepted");
  assert.ok(existsSync(join(root, LIST)));
});

test("body accepts Playwright's default video filename", () => {
  const f = withMedia(
    'printf "\\032\\105\\337\\2430123456789" > "$last/page@abc123.webm"',
  );
  assert.deepEqual(bodyOut(f).media, ["capture-media/page@abc123.webm"]);
});

function reviewedCapture(
  root: string,
  stored: Record<string, unknown>,
  original: Record<string, unknown>,
  capture: unknown,
) {
  const review = { ...original, capture };
  return { ...review, empty_seal: panelContext(root, stored, review) };
}

test("changing the reviewed number to match a replacement capture cannot authorize publication", () => {
  const f = withMedia();
  const { captures, reviews } = launchRecord(worktreeOf(f)) as {
    captures: Record<string, unknown>[];
    reviews: Record<string, unknown>[];
  };
  rewriteLaunch(f, (stored) => ({
    ...stored,
    captures: [{ ...captures[0], n: 2 }],
    reviews: [{ ...reviews[0], capture: 2 }],
  }));
  assertStopped(publishable(f), "review-inconsistent");
});

test("publication requires a positive safe capture number and a zero exit code even when the review agrees", () => {
  const f = withMedia();
  const { captures, reviews } = launchRecord(worktreeOf(f)) as {
    captures: Record<string, unknown>[];
    reviews: Record<string, unknown>[];
  };
  for (const [n, exit_code] of [
    [undefined, 0],
    [0, 0],
    [-1, 0],
    [1.5, 0],
    [2 ** 53, 0],
    [1, undefined],
    [1, null],
    [1, 1],
  ]) {
    rewriteLaunch(f, (stored) => ({
      ...stored,
      captures: [{ ...captures[0], n, exit_code }],
      reviews: [reviewedCapture(worktreeOf(f), stored, reviews[0], n)],
    }));
    const before = launchRecord(worktreeOf(f));
    assertStopped(publishable(f), "invalid-capture");
    assert.equal(
      outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) })).ok,
      true,
    );
    assert.deepEqual(launchRecord(worktreeOf(f)), before);
  }
  fakeRounds(f, CLEAN_REVIEWS);
  const resumed = ranOk(f);
  assert.deepEqual(actionsOf(resumed), ["capture", "review"]);
  assert.equal(resumed.verdict, "accepted");
  assert.equal(publishable(f).status, 0);
});

test("recapture cannot inherit an earlier review when a capture lost its number or reached the safe integer limit", () => {
  const f = withMedia();
  const { captures, reviews } = launchRecord(worktreeOf(f)) as {
    captures: Record<string, unknown>[];
    reviews: Record<string, unknown>[];
  };
  for (const n of [undefined, Number.MAX_SAFE_INTEGER]) {
    const capture = n ?? 1;
    rewriteLaunch(f, (stored) => ({
      ...stored,
      captures: [{ ...captures[0], n, exit_code: 1 }],
      reviews: [reviewedCapture(worktreeOf(f), stored, reviews[0], capture)],
    }));
    const shot = outputOf(captureAt(f));
    assert.equal(shot.decision, "execute");
    assert.ok(
      Number.isSafeInteger(shot.n) && Number(shot.n) > 0 && shot.n !== capture,
    );
    assertStopped(publishable(f), "not-accepted");
  }
});
