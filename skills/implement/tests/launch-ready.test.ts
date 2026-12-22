import assert from "node:assert/strict";
import test from "node:test";
import { checksOf } from "../scripts/publish.ts";
import * as fc from "fast-check";
import {
  fakePublishGh,
  ghCallsOf,
  type PublishGh,
} from "./_publish-fixture.ts";
import {
  BRANCH,
  CLEAN,
  ISSUE,
  PR_URL,
  REREAD_REPLY,
  agreedAfterChange,
  assertStopped,
  builtBodyAt,
  fakeRereader,
  fakeReviewer,
  git,
  headOf,
  launchFile,
  reused,
  outputOf,
  publishedOnce,
  reread,
  review,
  rewriteLaunch,
  run,
  type Fixture,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

const pushedDraft = reused("pushedDraft", () => {
  const f = publishedOnce();
  git(worktreeOf(f), "push", "-q", f.origin, `HEAD:refs/heads/${BRANCH}`);
  return f;
});

const draft = (plan: PublishGh = {}) => {
  const f = pushedDraft();
  fakePublishGh(f, {
    ...plan,
    pr: { number: 9, body: String(builtBodyAt(f, headOf(f))) },
  });
  return f;
};

const ready = (f: Fixture) => {
  const before = launchFile(f);
  const result = run(f, { action: "ready", worktree: worktreeOf(f) });
  assert.equal(launchFile(f), before);
  return result;
};

const blocked = (f: Fixture, reason: string, next?: string) => {
  assertStopped(ready(f), reason, next);
  assert.deepEqual(ghCallsOf(f, "ready"), []);
};

test("a media confirmation for a previous version cannot switch a new draft without media", () => {
  const f = draft();
  assertStopped(
    run(f, {
      action: "ready",
      worktree: worktreeOf(f),
      mediaChecked: "a".repeat(64),
    }),
    "media-confirmation-mismatch",
  );
  assert.deepEqual(ghCallsOf(f, "ready"), []);
});

const target = ["9", "--repo", "owner/repo"];

test("ready switches the published draft after one passing check and reads it back", () => {
  const f = draft();
  const result = ready(f);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const { next, ...fields } = outputOf(result);
  assert.equal((next as { action: string }).action, "report");
  assert.deepEqual(fields, {
    action: "ready",
    ok: true,
    number: 9,
    url: PR_URL,
    commit: headOf(f),
    switched: true,
    checks: [{ name: "check", bucket: "pass" }],
  });
  assert.deepEqual(
    ghCallsOf(f, "ready").map(({ args }) => args),
    [["pr", "ready", ...target]],
  );
});

test("ready skips closing issues, checks and switching for a ready PR", () => {
  const f = draft({ pulls: [{ live: { draft: false } }] });
  const result = ready(f);
  assert.equal(result.status, 0, result.stdout);
  const { next, ...fields } = outputOf(result);
  assert.equal((next as { action: string }).action, "report");
  assert.deepEqual(fields, {
    action: "ready",
    ok: true,
    number: 9,
    url: PR_URL,
    commit: headOf(f),
    switched: false,
    checks: [],
  });
  for (const call of ["view", "checks", "ready"] as const)
    assert.deepEqual(ghCallsOf(f, call), []);
});

const checks = (...buckets: string[]) =>
  JSON.stringify(buckets.map((bucket) => ({ name: bucket, bucket })));

for (const [stdout, status, stderr, reason] of [
  ["", 1, "検査の報告はありません", "no-checks"],
  [checks("pass"), 1, "", "pulls-unreadable"],
  [checks("pending"), 8, "", "checks-pending"],
  [checks("pending", "fail"), 8, "", "checks-failed"],
] as const) {
  test(`ready stops at ${reason} for checks exiting ${status} with ${stdout || stderr}`, () => {
    blocked(draft({ checks: { stdout, status, stderr } }), reason);
  });
}

test("empty checks require an empty rollup and never rely on the CLI language", () => {
  const checks = { stdout: "", status: 1, stderr: "no checks reported" };
  for (const rollup of [
    { stdout: "{}" },
    { stdout: '{"statusCheckRollup":[{}]}' },
    { stdout: '{"statusCheckRollup":[]}', status: 1 },
  ]) {
    blocked(draft({ checks, rollup }), "pulls-unreadable");
  }
});

test("only a nonempty list of passing checks with exit zero can switch a draft", async () => {
  const bucket = fc.constantFrom(
    "pass",
    "pending",
    "fail",
    "cancel",
    "skipping",
    "unknown",
    "",
  );
  await fc.assert(
    fc.property(
      fc.array(bucket),
      fc.constantFrom(0, 1, 8, null),
      (items, status) => {
        const result = checksOf(".", {
          stdout: checks(...items),
          status,
          stderr: "",
        });
        const expected = !items.length
          ? "no-checks"
          : items.some((b) => !b || b === "unknown")
            ? "pulls-unreadable"
            : items.some((b) => ["fail", "cancel", "skipping"].includes(b))
              ? "checks-failed"
              : items.includes("pending")
                ? "checks-pending"
                : status === 0
                  ? "pass"
                  : "pulls-unreadable";
        assert.equal(Array.isArray(result) ? "pass" : result.reason, expected);
      },
    ),
    {
      numRuns: 1000,
      examples: [
        [["pass"], 0],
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
    const result = checksOf(".", { stdout, status: 1, stderr: "" });
    assert.ok("reason" in result && result.reason === "pulls-unreadable");
  }
});

test("ready leaves a PR alone if somebody switched it during CI", () => {
  blocked(
    draft({ pulls: ["live", { live: { draft: false } }] }),
    "pr-mismatch",
  );
});

for (const digest of [undefined, "invalid"]) {
  test(`ready preserves the record and refuses an unverifiable body with digest ${digest}`, () => {
    const f = draft({ pulls: [{ live: { body: "different" } }] });
    rewriteLaunch(f, (stored) => ({
      ...stored,
      publications: (stored.publications as object[]).map((record) => ({
        ...record,
        body_digest: digest,
      })),
    }));
    blocked(f, "publications-unreadable");
  });
}

const repository = { owner: { login: "owner" }, name: "repo" };

for (const [stdout, status, reason] of [
  ["bad json", 0, "pulls-unreadable"],
  ['{"closingIssuesReferences":[]}', 1, "pulls-unreadable"],
  [
    JSON.stringify({ closingIssuesReferences: [{ number: ISSUE }] }),
    0,
    "closes-mismatch",
  ],
  [
    JSON.stringify({
      closingIssuesReferences: [
        { number: ISSUE, repository },
        { number: ISSUE + 1, repository },
      ],
    }),
    0,
    "closes-mismatch",
  ],
  [
    JSON.stringify({
      closingIssuesReferences: [
        {
          number: ISSUE,
          repository: { owner: { login: "owner" }, name: "other" },
        },
      ],
    }),
    0,
    "closes-mismatch",
  ],
] as const) {
  test(`ready stops before CI for view exiting ${status} with ${stdout}`, () => {
    const f = draft({ view: { stdout, status } });
    blocked(f, reason);
    assert.deepEqual(ghCallsOf(f, "checks"), []);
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
  [{ draft: null }, "pulls-unreadable"],
  [{ draft: "false" }, "pulls-unreadable"],
  [{ html_url: "https://github.com/other/repo/pull/9" }, "pr-mismatch"],
  [{ state: "closed" }, "pr-mismatch"],
  [{ body: "changed" }, "body-changed"],
] as const) {
  test(`ready detects ${reason} for ${JSON.stringify(live)} before checks and again immediately before switching`, () => {
    const f = draft({ pulls: [{ live }] });
    blocked(f, reason);
    assert.deepEqual(ghCallsOf(f, "view"), []);
    blocked(draft({ pulls: ["live", { live }] }), reason);
  });
}

test("ready stops on an accepted commit stacked after agreeing to a changed Issue", () => {
  const f = agreedAfterChange(publishedOnce);
  fakeRereader(f, "echo changed >> README.md\n" + REREAD_REPLY);
  assert.equal(reread(f).status, 0);
  fakeReviewer(f, CLEAN);
  assert.equal(outputOf(review(f)).verdict, "accepted");
  blocked(f, "not-published", "resume");
});

test("ready stops when the switch fails or the PR remains a draft", () => {
  assertStopped(
    ready(draft({ pulls: ["live", "live", { live: { state: "closed" } }] })),
    "pr-mismatch",
  );
  const f = draft({ failReady: true });
  const failed = assertStopped(ready(f), "ready-failed", "verify");
  assert.deepEqual((failed.next as { args: string[] }).args, [
    "resume",
    worktreeOf(f),
  ]);
  assert.match(String(failed.detail), /on purpose/);
  assertStopped(
    ready(draft({ pulls: ["live", "live", { live: { draft: true } }] })),
    "ready-failed",
  );
});

test("ready stops at not-done after a soft reset of the published commit", () => {
  const f = draft();
  git(worktreeOf(f), "reset", "--soft", "HEAD^");
  blocked(f, "not-done", "ask");
});

test("ready restores draft when the remote head moves during the switch", () => {
  const f = pushedDraft();
  const old = headOf(f);
  fakePublishGh(f, {
    pr: { number: 9, body: String(builtBodyAt(f, old)) },
    during: {
      call: "ready",
      index: 1,
      shell: `git -C '${f.origin}' update-ref refs/heads/${BRANCH} ${old}^`,
    },
  });
  const stopped = assertStopped(ready(f), "pr-mismatch");
  assert.match(String(stopped.detail), /Restored draft/);
  assert.deepEqual(
    ghCallsOf(f, "ready").map((call) => call.args),
    [
      ["pr", "ready", ...target],
      ["pr", "ready", ...target, "--undo"],
    ],
  );
});

test("ready reports an unconfirmed return to draft and never retries the switch", () => {
  const changed = {
    live: {
      draft: false,
      head: {
        ref: BRANCH,
        sha: "0".repeat(40),
        repo: { full_name: "owner/repo" },
      },
    },
  };
  const f = draft({ pulls: ["live", "live", changed, changed] });
  const stopped = assertStopped(ready(f), "ready-failed", "ask");
  assert.match(String(stopped.detail), /Could not confirm return to draft/);
  assert.deepEqual(
    ghCallsOf(f, "ready").map((call) => call.args),
    [
      ["pr", "ready", ...target],
      ["pr", "ready", ...target, "--undo"],
    ],
  );
});
