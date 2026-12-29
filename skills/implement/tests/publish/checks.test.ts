import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { checksOf } from "../../scripts/publish/checks.ts";
import * as fc from "fast-check";
import { fakePublishGh, ghCallsOf, type PublishGh } from "./fixture.ts";
import {
  BRANCH,
  PR_URL,
  agreedAfterChange,
  builtBodyAt,
  publishedOnce,
  published,
} from "../fixtures/publish.ts";
import {
  CHANGED_BODY,
  ghReplyPath,
  CLEAN,
  ISSUE,
  REREAD_REPLY,
  agree,
  assertStopped,
  fakeRereader,
  fakeReviewer,
  git,
  headOf,
  launchFile,
  reused,
  outputOf,
  assertSucceeded,
  reread,
  review,
  rewriteLaunch,
  run,
  type Fixture,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/launcher.ts";

useLaunchFixture();

const pushedPR = reused(() => {
  const f = publishedOnce();
  git(worktreeOf(f), "push", "-q", f.origin, `HEAD:refs/heads/${BRANCH}`);
  return f;
});

const publishedPR = (plan: PublishGh = {}) => {
  const f = pushedPR();
  fakePublishGh(f, {
    ...plan,
    pr: { number: 9, body: String(builtBodyAt(f, headOf(f))) },
  });
  return f;
};

const verify = (f: Fixture) => {
  const before = launchFile(f);
  const result = run(f, {
    action: "verify",
    worktree: worktreeOf(f),
  });
  assert.equal(launchFile(f), before);
  for (const call of ["create", "edit", "ready"] as const)
    assert.deepEqual(ghCallsOf(f, call), []);
  return result;
};

const blocked = (f: Fixture, reason: string, next?: string) => {
  assertStopped(verify(f), reason, next);
};

test("CI reports the published commit even when the remote Issue has since changed", () => {
  const f = publishedPR();
  writeFileSync(ghReplyPath(f), JSON.stringify(CHANGED_BODY));
  const result = verify(f);
  assert.deepEqual(ghCallsOf(f, "view"), []);
  assert.deepEqual(assertSucceeded(result), {
    action: "verify",
    ok: true,
    number: 9,
    url: PR_URL,
    commit: headOf(f),
    checks: [{ name: "check", bucket: "pass" }],
    next: { action: "report", condition: "publication-verified" },
  });
});

const checks = (...buckets: string[]) =>
  JSON.stringify(buckets.map((bucket) => ({ name: bucket, bucket })));

for (const [stdout, status, stderr, reason] of [
  ["", 1, "検査の報告はありません", "no-checks"],
  [checks("pass"), 1, "", "pulls-unreadable"],
  [checks("pending"), 8, "", "checks-pending"],
  [checks("pending", "fail"), 8, "", "checks-failed"],
] as const) {
  test(`verify stops at ${reason} for checks exiting ${status} with ${stdout || stderr}`, () => {
    blocked(publishedPR({ checks: { stdout, status, stderr } }), reason);
  });
}

test("empty checks require an empty rollup and never rely on the CLI language", () => {
  const checks = { stdout: "", status: 1, stderr: "no checks reported" };
  for (const rollup of [
    { stdout: "{}" },
    { stdout: '{"statusCheckRollup":[{}]}' },
    { stdout: '{"statusCheckRollup":[]}', status: 1 },
  ]) {
    blocked(publishedPR({ checks, rollup }), "pulls-unreadable");
  }
});

test("only a nonempty list of passing checks with exit zero can pass verification", async () => {
  const bucket = fc.constantFrom(
    "pass",
    "pending",
    "fail",
    "cancel",
    "skipping",
    "unknown",
    "",
  );
  function expected(items: string[], status: number | null) {
    if (!items.length) return "no-checks";
    if (items.includes("") || items.includes("unknown"))
      return "pulls-unreadable";
    if (items.some((b) => ["fail", "cancel", "skipping"].includes(b)))
      return "checks-failed";
    if (items.includes("pending")) return "checks-pending";
    return status === 0 ? "pass" : "pulls-unreadable";
  }
  await fc.assert(
    fc.property(
      fc.array(bucket),
      fc.constantFrom(0, 1, 8, null),
      (items, status) => {
        const result = checksOf({
          stdout: checks(...items),
          status,
          stderr: "",
        });
        const actual = Array.isArray(result) ? "pass" : result.reason;
        assert.equal(actual, expected(items, status));
        if (Array.isArray(result))
          assert.deepEqual(
            result,
            items.map((bucket) => ({ name: bucket, bucket })),
          );
        else if (result.reason === "checks-failed")
          assert.deepEqual(
            result.failures,
            items
              .filter((b) => b === "fail")
              .map((name) => ({ name, link: undefined })),
          );
      },
    ),
    {
      numRuns: 1000,
      examples: [
        [["pass"], 0],
        [["pending", "cancel", "fail", "fail", "skipping"], 8],
        [["fail", "unknown"], 1],
        [["pending"], 0],
        [["pass", "cancel"], 1],
        [["skipping"], 0],
        [["fail"], 1],
        [["unknown"], 0],
        [[""], 0],
        [[], 0],
      ],
    },
  );
  for (const stdout of ["", "{}", "[null]", "[{}]"]) {
    const result = checksOf({ stdout, status: 1, stderr: "" });
    assert.ok("reason" in result && result.reason === "pulls-unreadable");
  }
});

test("CI follows the recorded commit despite edits to PR metadata", () => {
  const f = publishedPR({
    pulls: [
      "live",
      {
        live: {
          draft: true,
          body: "changed",
          user: { login: "other" },
          base: { ref: "other", repo: { full_name: "owner/repo" } },
        },
      },
    ],
  });
  rewriteLaunch(f, (stored) => ({
    ...stored,
    publication: {
      ...(stored.publication as object),
      actor: undefined,
      body_digest: undefined,
    },
  }));
  const result = assertSucceeded(verify(f));
  assert.equal(result.commit, headOf(f));
  assert.match(String(result.warning), /draft/);
});

const repository = { owner: { login: "owner" }, name: "repo" };

const otherIssue = {
  number: ISSUE,
  url: `https://github.com/other/repo/issues/${ISSUE}`,
};

for (const [stdout, status] of [
  ["bad json", 0],
  ['{"closingIssuesReferences":[]}', 1],
] as const) {
  test(`recovery refuses to record publication for view exiting ${status} with ${stdout}`, () => {
    const f = publishedPR({ view: { stdout, status } });
    const before = launchFile(f);
    assertStopped(published(f), "pulls-unreadable");
    assert.equal(launchFile(f), before);
    assert.deepEqual(ghCallsOf(f, "checks"), []);
  });
}

for (const closingIssuesReferences of [
  [{ number: ISSUE }],
  [{ number: ISSUE + 1, repository }],
  [otherIssue],
  [
    {
      ...otherIssue,
      id: "I_other",
      repository: {
        id: "R_other",
        name: "repo",
        owner: { id: "U_other", login: "other" },
      },
    },
  ],
  [
    { number: ISSUE, repository },
    { number: ISSUE + 1, repository },
  ],
  [{ number: ISSUE, repository: { owner: repository.owner, name: "other" } }],
]) {
  const stdout = JSON.stringify({ closingIssuesReferences });
  test(`recovery refuses mismatched closing issues before recording: ${stdout}`, () => {
    const f = publishedPR({ view: { stdout } });
    const before = launchFile(f);
    assertStopped(published(f), "closes-mismatch");
    assert.equal(launchFile(f), before);
    assert.deepEqual(ghCallsOf(f, "checks"), []);
  });
}

for (const [call, index] of [
  ["pulls", 1],
  ["checks", 1],
  ["pulls", 2],
] as const) {
  test(`verify reports local changes after ${call} lookup ${index} before reporting success`, () => {
    const f = publishedPR({
      during: { call, index, shell: "git commit -q --allow-empty -m stacked" },
    });
    const commit = headOf(f);
    const ci = assertSucceeded(verify(f));
    assert.equal(ci.commit, commit);
    assert.match(String(ci.warning), /local worktree differs/i);
    assert.notEqual(headOf(f), commit);
  });
}

for (const [live, reason] of [
  [
    {
      head: {
        ref: BRANCH,
        sha: "0".repeat(40),
        repo: { full_name: "owner/repo" },
      },
    },
    "pr-mismatch",
  ],
  [{ html_url: "https://github.com/other/repo/pull/9" }, "pr-mismatch"],
  [{ state: "closed" }, "pr-mismatch"],
] as const) {
  test(`verify detects ${reason} for ${JSON.stringify(live)} before checks and again after CI`, () => {
    const f = publishedPR({ pulls: [{ live }] });
    blocked(f, reason);
    assert.deepEqual(ghCallsOf(f, "checks"), []);
    blocked(publishedPR({ pulls: ["live", { live }] }), reason);
  });
}

for (const restore of [false, true]) {
  test(`the same HEAD cannot reuse publication after re-agreement${restore ? " even if the Issue returns to its original text" : ""}`, () => {
    const f = agreedAfterChange(pushedPR);
    fakePublishGh(f, {
      pr: { number: 9, body: String(builtBodyAt(f, headOf(f))) },
    });
    if (restore) assertSucceeded(agree(f));
    else writeFileSync(ghReplyPath(f), JSON.stringify(CHANGED_BODY));
    blocked(f, "not-published", "resume");
    assert.deepEqual(ghCallsOf(f, "checks"), []);
  });
}

test("verify stops on an accepted commit stacked after agreeing to a changed Issue", () => {
  const f = agreedAfterChange(publishedOnce);
  fakeRereader(f, "echo changed >> README.md\n" + REREAD_REPLY);
  assertSucceeded(reread(f));
  fakeReviewer(f, CLEAN);
  assert.equal(outputOf(review(f)).verdict, "accepted");
  blocked(f, "not-published", "resume");
});

test("CI stays bound to the PR commit across a local soft reset", () => {
  const f = publishedPR();
  const commit = headOf(f);
  git(worktreeOf(f), "reset", "--soft", "HEAD^");
  const ci = assertSucceeded(verify(f));
  assert.equal(ci.commit, commit);
  assert.match(String(ci.warning), /local worktree differs/i);
});

test("cancelled or skipped checks do not authorize CI repair", () => {
  for (const bucket of ["cancel", "skipping"]) {
    const f = publishedPR({ checks: { stdout: checks(bucket), status: 1 } });
    const result = assertStopped(verify(f), "checks-failed");
    assert.equal((result.next as { args?: string[] }).args, undefined);
  }
});
