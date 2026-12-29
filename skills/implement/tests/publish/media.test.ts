import { confirmation } from "../../scripts/launch/state.ts";
import { matchBody } from "../../scripts/publish/media.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fakePublishGh, ghCallsOf, onOrigin } from "./fixture.ts";
import {
  ASSET_A,
  ASSET_B,
  BRANCH,
  CLIP,
  LIST,
  PR_URL,
  mismatchDetail,
  bodyText,
  bothAttached,
  committed,
  expectedBody,
  imageAttached,
  matchingPull,
  publishable,
  published,
  publishedOnce,
  publicationOf,
  publicationReply,
  twoMedia,
  videoAttached,
  withMedia,
  withPulls,
  writeBody,
} from "../fixtures/publish.ts";
import {
  run,
  type Fixture,
  git,
  reused,
  review,
  assertStopped,
  commitAll,
  headOf,
  launchRecord,
  assertSucceeded,
  outputOf,
  commitChange,
  rewriteLaunch,
  sha256,
  worktreeOf,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import {
  PNG,
  captureAt,
  SCREEN,
  capturedAndReviewed,
  capturing,
  fakeCapture,
  planCapture,
  writeCaptureScript,
  WRITE_PNG,
  reportMedia,
} from "../fixtures/capture.ts";

useLaunchFixture();

const WRITE_TWO_PNGS = `cp "$LOGS/shot.png" "$last/list.png"\ncp "$LOGS/shot.png" "$last/more.png"\n${reportMedia("more.png", "list.png")}`;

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

const publishedWithMedia = reused(() => {
  const f = withMedia();
  const attached = imageAttached(bodyText(f), LIST, ASSET_A);
  withPulls(f, [matchingPull(f, { body: attached })]);
  const result = published(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return f;
});

function pullWithBody(f: Fixture, body: string) {
  fakePublishGh(f);
  onOrigin(f, headOf(f), { number: 9, body });
  return () => run(f, { action: "verify", worktree: worktreeOf(f) });
}

test("an unrelated capture record does not invalidate a publication without media", () => {
  const f = publishedOnce();
  const verify = pullWithBody(f, bodyText(f));
  rewriteLaunch(f, (stored) => ({
    ...stored,
    captures: [{ n: 1, tree: "old", outcome: "failed" }],
  }));
  assertSucceeded(verify());
});

test("verify refuses an older PR without the capture reviewed on the same commit", () => {
  const f = publishedOnce();
  const commit = headOf(f);
  const body = bodyText(f);
  writeFileSync(join(f.logs, "shot.png"), PNG);
  planCapture(f);
  fakeCapture(f, WRITE_PNG);
  capturedAndReviewed(f);
  assert.equal(headOf(f), commit);
  assert.deepEqual(bodyOut(f).media, [LIST]);
  const verify = pullWithBody(f, body);
  assertStopped(verify(), "media-mismatch", "ask");
  assert.deepEqual(ghCallsOf(f, "ready"), []);
});

test("CI verification uses the uploaded body even if the local image changes", () => {
  const f = publishedWithMedia();
  const body = imageAttached(bodyText(f), LIST, ASSET_A);
  const [capture] = launchRecord(worktreeOf(f)).captures as {
    output: string;
  }[];
  writeFileSync(join(capture.output, "review", "list.png"), "changed locally");
  assertSucceeded(pullWithBody(f, body)());
});

test("an uploaded attachment does not cover a new shot with the same name", () => {
  const f = publishedWithMedia();
  const body = imageAttached(bodyText(f), LIST, ASSET_A);
  const verify = pullWithBody(f, body);
  assertSucceeded(verify());
  writeCaptureScript(f, "export default async () => {}");
  writeFileSync(
    join(f.logs, "shot.png"),
    Buffer.concat([PNG, Buffer.from("new")]),
  );
  capturedAndReviewed(f);
  assertStopped(verify(), "media-mismatch");
  bodyText(f);
  assertStopped(verify(), "media-mismatch");
  assert.deepEqual(ghCallsOf(f, "ready"), []);
});

test("a Media heading in prose does not require attachments", () => {
  const f = committed();
  publicationReply(f, (review) => ({
    ...review,
    body: "Check these headings\n## Media\nwhen writing docs",
  }));
  const body = bodyText(f);
  assert.ok(body.includes("\n## Media\n"));
  withPulls(f, [matchingPull(f, { body })]);
  assertSucceeded(published(f));
  const verify = pullWithBody(f, body);
  assert.equal(outputOf(verify()).ok, true);
});

test("only the generated Media section may replace a repeated attachment reference", () => {
  const f = withMedia();
  const prose = `## Media\n\n![${LIST}](${LIST})`;
  publicationReply(f, (review) => ({ ...review, body: prose }));
  const built = bodyText(f);
  const changed = imageAttached(built, LIST, ASSET_A);
  withPulls(f, [matchingPull(f, { body: changed })]);
  assertStopped(published(f), "pr-mismatch");
  assert.equal(launchRecord(worktreeOf(f)).publication, undefined);
  const body = changed.replace(imageAttached(prose, LIST, ASSET_A), prose);
  withPulls(f, [matchingPull(f, { body })]);
  assertSucceeded(published(f));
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
  const f = withMedia(
    `cp "$LOGS/shot.png" "$last/my shot.png"\n${reportMedia("my shot.png")}`,
  );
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
  assert.equal(assertSucceeded(published(f)).body_digest, sha256(body));
  assert.notEqual(sha256(body), sha256(built));
  assert.equal(publicationOf(f).body_digest, sha256(body));
});

test("published stops with media-unattached naming the media still relative and every media, and adds no publication", () => {
  const f = twoMedia();
  const built = bodyText(f);
  const detailOf = (paths: string) =>
    `The body of ${PR_URL} still holds the relative reference of ${paths}.`;
  const cases: [string, string, string][] = [
    ["none attached", built, `${CLIP}, ${LIST}`],
    ["only the image attached", imageAttached(built, LIST, ASSET_A), CLIP],
    ["only the video attached", videoAttached(built, CLIP, ASSET_B), LIST],
  ];
  for (const [label, body, paths] of cases) {
    withPulls(f, [matchingPull(f, { body })]);
    assert.equal(
      assertStopped(published(f), "media-unattached", "ask").detail,
      detailOf(paths),
      label,
    );
    assert.equal(launchRecord(worktreeOf(f)).publication, undefined, label);
  }
});

test("only exact media substitutions count as uploaded", () => {
  const built = `## Media\n\n\`${CLIP}\`\n\n![${CLIP}](${CLIP})\n\n\`${LIST}\`\n\n![${LIST}](${LIST})\n`;
  const expected = {
    key: "target",
    media: [CLIP, LIST],
    digest: confirmation("target", built),
  };
  const match = (body: unknown) => matchBody(expected, body);
  assert.equal(match("edited prose\n\n" + bothAttached(built)), null);
  assert.equal(
    matchBody({ ...expected, key: "another review" }, bothAttached(built)),
    null,
  );
  assert.deepEqual(match(built)?.missing, [CLIP, LIST]);
  assert.deepEqual(match(imageAttached(built, LIST, ASSET_A))?.missing, [CLIP]);
  assert.deepEqual(match(bothAttached(built)), {
    body: bothAttached(built),
    missing: [],
  });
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
    [
      "changed image label",
      bothAttached(built).replace(`![${LIST}]`, "![different]"),
    ],
    [
      "changed text between attachments",
      bothAttached(built).replace(`\`${LIST}\``, "different"),
    ],
    ["one more character", `${bothAttached(built)}x`],
    ["null", null],
  ];
  for (const [label, body] of bodies) assert.equal(match(body), null, label);
});

test("published names invalid media bodies last in the mismatched fields", () => {
  const f = twoMedia();
  const built = bodyText(f);
  const changed = bothAttached(built).replace(`![${LIST}]`, "![different]");
  withPulls(f, [matchingPull(f, { body: changed })]);
  assert.equal(
    assertStopped(published(f), "pr-mismatch").detail,
    mismatchDetail("body"),
  );
  assert.equal(publicationOf(f), undefined);
  withPulls(f, [
    matchingPull(f, { draft: true, body: `${bothAttached(built)}x` }),
  ]);
  assert.equal(
    assertStopped(published(f), "pr-mismatch").detail,
    mismatchDetail("draft, body"),
  );
});

test("publishable on a stacked commit compares the pull request body with the digest of the body after attaching", () => {
  const f = publishedWithMedia();
  const publication = publicationOf(f);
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

test("publication compares reviewed file metadata independently of JSON key order", () => {
  const f = withMedia();
  const before = bodyOut(f);
  rewriteLaunch(f, (stored) => {
    const [shot] = stored.captures as {
      files: { name: string; size: number; sha256: string }[];
    }[];
    const [{ name, size, sha256 }] = shot.files;
    return {
      ...stored,
      captures: [{ ...shot, files: [{ sha256, size, name }] }],
    };
  });
  assert.equal(bodyOut(f).body_digest, before.body_digest);
});

test("files outside the review directory stay out of the PR before and after review", () => {
  const f = withMedia(`echo progress
echo secret > "$last/../debug.log"
echo other > "$last/../other.png"
${WRITE_PNG}`);
  const [shot] = launchRecord(worktreeOf(f)).captures as {
    output: string;
    files: { name: string }[];
  }[];
  assert.deepEqual(
    shot.files.map((file) => file.name),
    ["list.png"],
  );
  writeFileSync(join(shot.output, "later.png"), "later");
  assert.deepEqual(bodyOut(f).media, [LIST]);
  const text = bodyText(f);
  assert.ok(text.includes(LIST));
  assert.doesNotMatch(text, /later.png|other.png|debug.log|capture.ts/);
});

test("changing a reviewed image outside Git without changing its size stops body generation", () => {
  const f = withMedia();
  const [capture] = launchRecord(worktreeOf(f)).captures as {
    output: string;
  }[];
  const changed = Buffer.from(PNG);
  changed[changed.length - 1] ^= 1;
  writeFileSync(join(capture.output, "review", "list.png"), changed);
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
    capture_required: true,
    captures: [{ n: 1, outcome: "passed", installed }],
  }));
  assertStopped(review(f), "not-captured");
  assertStopped(writeBody(f), "not-accepted");
  assert.ok(existsSync(join(root, LIST)));
});

test("body accepts Playwright's default video filename", () => {
  const f = withMedia(
    `echo clip > "$last/page@abc123.webm"\n${reportMedia("page@abc123.webm")}`,
  );
  assert.deepEqual(bodyOut(f).media, ["capture-media/page@abc123.webm"]);
});
