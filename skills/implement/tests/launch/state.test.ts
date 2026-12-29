import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt, worktreeStateOf } from "../../scripts/launch/state.ts";
import {
  implementAndFinalize,
  acceptAndFinalize,
  assertSucceeded,
  continueWork,
  unfinished,
  agreedAfterChange,
  assertStopped,
  baseOf,
  CHANGED_BODY,
  FEATURE_TITLE,
  type Fixture,
  fakeClaude,
  fakeRereader,
  git,
  implementAt,
  headOf,
  ISSUE,
  launchRecord,
  prepared,
  publicationOf,
  publishedOnce,
  reread,
  REREAD_REPLY,
  SESSION_REPLY,
  worktreeOf,
  useLaunchFixture,
} from "../fixtures/launcher.ts";

useLaunchFixture();

const SESSION_TREE = 'git rev-parse "HEAD^{tree}" > "$LOGS/session-tree"\n';

const sessionTreeOf = (f: Fixture): string =>
  readFileSync(join(f.logs, "session-tree"), "utf8").trim();

const commitEdit = (text: string, extra = ""): string =>
  `echo '${text}' >> README.md\ngit commit -q ${extra}-am '${text}'\n`;

const TWO_COMMITS = commitEdit("first") + commitEdit("second");

const assertOneCommitOn = (f: Fixture, onto: string, files: string[]): void => {
  assert.equal(headOf(f, "HEAD^"), onto);
  assert.equal(
    git(worktreeOf(f), "log", "-1", "--format=%s"),
    `${FEATURE_TITLE} (#${ISSUE})`,
  );
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "");
  assert.deepEqual(
    git(worktreeOf(f), "diff", "--name-only", onto, "HEAD").split("\n"),
    files,
  );
};

test("worktree state reports the committed tree and rejects a merge with the same tree", () => {
  const f = prepared();
  const root = worktreeOf(f);
  const { launch, stored } = preparedAt(root)!;
  const tree = headOf(f, "HEAD^{tree}");
  const commit = git(root, "commit-tree", tree, "-p", launch.base, "-m", "one");
  git(root, "update-ref", "HEAD", commit);
  assert.deepEqual(worktreeStateOf(root, stored, launch), {
    done: true,
    head: commit,
    tree,
  });
  const merge = git(
    root,
    "commit-tree",
    tree,
    "-p",
    launch.base,
    "-p",
    commit,
    "-m",
    "merge",
  );
  git(root, "update-ref", "HEAD", merge);
  const state = worktreeStateOf(root, stored, launch);
  assert.ok(!state.done && state.restackOnto === launch.base);
});

test("implement commits what the session leaves uncommitted, untracked files included, as one commit with the Issue title on the base", () => {
  const f = prepared();
  fakeClaude(
    f,
    `echo changed >> README.md\necho new > NEW.txt\n${SESSION_REPLY}`,
  );
  const result = implementAndFinalize(f);
  assert.equal(result.status, 0, result.stdout);
  assertOneCommitOn(f, baseOf(f), ["NEW.txt", "README.md"]);
});

test("implement includes the isolated commit and untracked file in the Issue commit", () => {
  const f = prepared();
  fakeClaude(f, `${commitEdit("first")}echo new > NEW.txt\n${SESSION_REPLY}`);
  const result = implementAndFinalize(f);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(headOf(f, "HEAD^"), baseOf(f));
  assert.equal(
    git(worktreeOf(f), "log", "-1", "--format=%s"),
    `${FEATURE_TITLE} (#${ISSUE})`,
  );
  assert.deepEqual(
    git(worktreeOf(f), "diff", "--name-only", baseOf(f), "HEAD").split("\n"),
    ["NEW.txt", "README.md"],
  );
});

test("implement stops with not-done naming HEAD when the session commits nothing and HEAD stays at the base", () => {
  const f = prepared();
  fakeClaude(f, SESSION_REPLY);
  const out = assertStopped(implementAt(f), "not-done");
  assert.equal(
    out.detail,
    `HEAD of the worktree ${worktreeOf(f)} is ${baseOf(f)}, the commit to stack the change on, so the change is not committed.`,
  );
});

test("implement succeeds when the session stacks exactly one commit on the base and leaves nothing uncommitted", () => {
  const f = prepared();
  fakeClaude(f, `${commitEdit("changed")}${SESSION_REPLY}`);
  assertSucceeded(implementAndFinalize(f));
  assert.equal(headOf(f, "HEAD^"), baseOf(f));
});

test("reread after a publication succeeds when HEAD is the published commit and nothing is uncommitted", () => {
  const f = agreedAfterChange(publishedOnce);
  fakeRereader(f, REREAD_REPLY);
  const result = reread(f);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(headOf(f), publicationOf(f)?.commit);
});

test("reread after a publication commits the change the session leaves as one commit on top of the published commit", () => {
  const f = agreedAfterChange(publishedOnce);
  const publishedCommit = String(publicationOf(f)?.commit);
  fakeRereader(f, `echo changed >> README.md\n${REREAD_REPLY}`);
  const result = reread(f);
  assert.equal(result.status, 0, result.stdout);
  assertSucceeded(acceptAndFinalize(f));
  assertOneCommitOn(f, publishedCommit, ["README.md"]);
});

test("implement folds two commits on the base into one commit with the Issue title, keeping the tree", () => {
  const f = prepared();
  fakeClaude(f, TWO_COMMITS + SESSION_TREE + SESSION_REPLY);
  const result = implementAndFinalize(f);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(headOf(f, "HEAD^"), baseOf(f));
  assert.equal(headOf(f, "HEAD^{tree}"), sessionTreeOf(f));
  assert.equal(
    git(worktreeOf(f), "log", "-1", "--format=%s"),
    `${FEATURE_TITLE} (#${ISSUE})`,
  );
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "");
});

test("reread restacks an amended published commit as one commit on top of the published commit, keeping the tree", () => {
  const f = agreedAfterChange(publishedOnce);
  const publishedCommit = String(publicationOf(f)?.commit);
  fakeRereader(
    f,
    commitEdit("amended", "--amend ") + SESSION_TREE + REREAD_REPLY,
  );
  const result = reread(f);
  assert.equal(result.status, 0, result.stdout);
  assertSucceeded(acceptAndFinalize(f));
  assert.equal(headOf(f, "HEAD^"), publishedCommit);
  assert.equal(headOf(f, "HEAD^{tree}"), sessionTreeOf(f));
  git(worktreeOf(f), "merge-base", "--is-ancestor", publishedCommit, "HEAD");
});

test("implement resets HEAD to the base and stops with not-done when the session's commits cancel out", () => {
  const f = prepared();
  fakeClaude(
    f,
    `${commitEdit("first")}git revert --no-edit HEAD >/dev/null\n${SESSION_TREE}${SESSION_REPLY}`,
  );
  const out = assertStopped(implementAt(f), "not-done");
  assert.equal(headOf(f), baseOf(f));
  assert.equal(headOf(f, "HEAD^{tree}"), sessionTreeOf(f));
  assert.match(
    String(out.detail),
    /the commit to stack the change on, so the change is not committed\.$/,
  );
});

test("implement stops with commit-failed carrying the hook output when the pre-commit hook rejects the restacked commit", () => {
  const f = prepared();
  const hook = git(
    worktreeOf(f),
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "hooks/pre-commit",
  );
  fakeClaude(
    f,
    commitEdit("first", "--no-verify ") +
      commitEdit("second", "--no-verify ") +
      SESSION_REPLY,
  );
  writeFileSync(hook, "#!/bin/sh\necho rejected by the hook >&2\nexit 1\n", {
    mode: 0o755,
  });
  const out = assertStopped(implementAndFinalize(f), "commit-failed");
  assert.match(String(out.detail), /rejected by the hook/);
});

test("implement stops with commit-failed carrying the hook output and keeps the change uncommitted when the pre-commit hook rejects the commit launch.ts makes", () => {
  const f = prepared();
  const hook = git(
    worktreeOf(f),
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "hooks/pre-commit",
  );
  fakeClaude(f, `echo changed >> README.md\n${SESSION_REPLY}`);
  writeFileSync(hook, "#!/bin/sh\necho rejected by the hook >&2\nexit 1\n", {
    mode: 0o755,
  });
  const out = assertStopped(implementAndFinalize(f), "commit-failed");
  assert.match(String(out.detail), /rejected by the hook/);
  assert.deepEqual(out.next, {
    action: "resume",
    condition: "commit-retry",
    args: ["resume", worktreeOf(f)],
  });
  assert.equal(headOf(f), baseOf(f));
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "M  README.md");
});

for (const [reason, change] of [
  ["issue-unreadable", 'rm "$LOGS/gh-reply.json"\n'],
  [
    "requirements-changed",
    `printf '%s' '${JSON.stringify(CHANGED_BODY)}' > "$LOGS/gh-reply.json"\n`,
  ],
] as const) {
  test(`continue stops with ${reason} and leaves HEAD where the session put it when the Issue cannot be matched before a restack`, () => {
    const f = unfinished();
    fakeClaude(
      f,
      TWO_COMMITS +
        change +
        'git rev-parse HEAD > "$LOGS/session-head"\n' +
        SESSION_REPLY,
    );
    assertStopped(continueWork(f), reason);
    assert.equal(
      headOf(f),
      readFileSync(join(f.logs, "session-head"), "utf8").trim(),
    );
    assert.equal(
      git(worktreeOf(f), "rev-list", "--count", `${baseOf(f)}..HEAD`),
      "2",
    );
    assert.equal(
      typeof (launchRecord(worktreeOf(f)).implement as Record<string, unknown>)
        .at,
      "string",
    );
  });
}
