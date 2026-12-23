/// <reference types="node" />
import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  ISSUE,
  ISSUE_REPLY,
  REPO_REPLY,
  remotesOf,
  digestOf,
  git,
  isolatedEnv,
  commitFile,
  commitToBase,
  type Fixture,
  fixture,
  fakeGh,
  fakeGit,
  run,
  prepare,
  assertSucceeded,
  outputOf,
  assertStopped,
  worktreeOf,
  launchRecord,
  launchPathOf,
  interceptGit,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

function prepareWithHost(f: Fixture, host: string): SpawnSyncReturns<string> {
  return run(
    f,
    { action: "prepare", repo: f.repo, issue: ISSUE },
    { GH_HOST: host },
  );
}

test("prepare in a repo without .dotagents.json creates the branch and a worktree at origin's default branch, and records the repository of origin and the default branch of gh in launch.json", () => {
  const f = fixture();
  assert.equal(existsSync(join(f.repo, ".dotagents.json")), false);
  const out = assertSucceeded(prepare(f));
  const worktree = worktreeOf(f);
  const base = git(f.origin, "rev-parse", "main");
  assert.deepEqual(out, {
    action: "prepare",
    ok: true,
    issue: ISSUE,
    branch: `feat/${ISSUE}-publish-gate-ts`,
    worktree,
    base,
  });
  assert.equal(git(worktree, "rev-parse", "HEAD"), base);
  assert.equal(
    git(worktree, "branch", "--show-current"),
    `feat/${ISSUE}-publish-gate-ts`,
  );
  assert.ok(
    existsSync(launchPathOf(f)),
    "launch.json is in the record directory",
  );
  assert.ok(
    !existsSync(join(worktree, "node_modules")),
    "no install without a lockfile",
  );
  assert.ok(
    !existsSync(join(dirname(launchPathOf(f)), "config.json")),
    "config.json is not in the record directory",
  );
  assert.deepEqual(launchRecord(worktree), {
    issue: ISSUE,
    repository: "owner/repo",
    branch: `feat/${ISSUE}-publish-gate-ts`,
    base,
    base_branch: "main",
    issue_digest: digestOf(ISSUE_REPLY),
  });
});

test("prepare builds the worktree from origin/develop and records base_branch develop when gh names develop as the default branch", () => {
  const f = fixture();
  git(f.repo, "checkout", "-q", "-b", "develop");
  commitFile(f.repo, "DEVELOP.md", "develop\n");
  git(f.repo, "push", "-q", "origin", "develop");
  git(f.repo, "checkout", "-q", "main");
  const develop = git(f.origin, "rev-parse", "develop");
  assert.notEqual(develop, git(f.origin, "rev-parse", "main"));
  fakeGh(f, ISSUE_REPLY, {
    ...REPO_REPLY,
    defaultBranchRef: { name: "develop" },
  });
  const result = prepare(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(outputOf(result).base, develop);
  assert.equal(git(worktreeOf(f), "rev-parse", "HEAD"), develop);
  assert.equal(launchRecord(worktreeOf(f)).base_branch, "develop");
});

test("prepare builds the worktree from origin's commit after the fetch, even when the local base branch is behind", () => {
  const f = fixture();
  const other = join(f.root, "other");
  git(f.root, "clone", "-q", f.origin, other);
  commitFile(other, "NEW.md", "new\n");
  git(other, "push", "-q", "origin", "main");
  const pushed = git(other, "rev-parse", "HEAD");
  assert.notEqual(git(f.repo, "rev-parse", "main"), pushed);
  const result = prepare(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(outputOf(result).base, pushed);
  assert.equal(git(worktreeOf(f), "rev-parse", "HEAD"), pushed);
});

test("prepare reads no key of .dotagents.json, and succeeds when its keys have shapes no rule accepts", () => {
  const f = fixture({
    check: 1,
    ciChecks: [],
    repository: "other/name",
    remote: "nowhere",
    baseBranch: "-x",
    setup: "touch made-by-setup; exit 1",
  });
  const result = prepare(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(outputOf(result).ok, true);
  assert.ok(
    !existsSync(join(worktreeOf(f), "made-by-setup")),
    "the setup did not run in the worktree",
  );
  assert.equal(launchRecord(worktreeOf(f)).repository, "owner/repo");
  assert.equal(launchRecord(worktreeOf(f)).base_branch, "main");
});

test("prepare leaves an unrecorded directory in LAUNCH_SWEEP_PLACES alone even at age zero", () => {
  const f = fixture();
  const place = join(f.root, "sweep-place");
  const dir = join(place, "launch-AbC123");
  mkdirSync(join(dir, "inner"), { recursive: true });
  writeFileSync(join(dir, "inner", "file.txt"), "content\n");
  const result = run(
    f,
    { action: "prepare", repo: f.repo, issue: ISSUE },
    { LAUNCH_SWEEP_PLACES: place, LAUNCH_SWEEP_AGE_MS: "0" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(outputOf(result).ok, true);
  assert.equal(existsSync(dir), true);
});

test("the environment for a launched launch.ts names no place to sweep", () => {
  assert.equal(isolatedEnv().LAUNCH_SWEEP_PLACES, "");
});

const ALLOW_FILE_PROTOCOL = {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "protocol.file.allow",
  GIT_CONFIG_VALUE_0: "always",
};

function fixtureWithSubmodule(): Fixture {
  const f = fixture();
  const sub = join(f.root, "sub");
  git(f.root, "init", "-q", "-b", "main", sub);
  commitFile(sub, "SUB.md", "sub\n");
  git(
    f.repo,
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "add",
    "-q",
    sub,
    "sub",
  );
  git(f.repo, "commit", "-q", "-m", "add submodule");
  git(f.repo, "push", "-q", "origin", "main");
  return f;
}

test("prepare checks out the submodule files into the worktree and leaves its status clean when the repo has .gitmodules", () => {
  const f = fixtureWithSubmodule();
  const result = run(
    f,
    { action: "prepare", repo: f.repo, issue: ISSUE },
    ALLOW_FILE_PROTOCOL,
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(outputOf(result).ok, true);
  const worktree = worktreeOf(f);
  assert.ok(
    existsSync(join(worktree, "sub", "SUB.md")),
    "the submodule file is in the worktree",
  );
  assert.equal(git(worktree, "status", "--porcelain"), "");
  assert.ok(existsSync(launchPathOf(f)), "launch.json is recorded");
});

test("prepare cuts the branch description from a title of five or more English words at four words", () => {
  const f = fixture();
  fakeGh(f, {
    ...ISSUE_REPLY,
    title: "[Bug] alpha beta gamma delta epsilon zeta",
  });
  const result = prepare(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(outputOf(result).branch, `fix/${ISSUE}-alpha-beta-gamma-delta`);
});

const branchOf = (f: Fixture): string =>
  git(f.repo, "branch", "--list", `feat/${ISSUE}-publish-gate-ts`);

function assertNothingCreated(f: Fixture): void {
  assert.equal(existsSync(worktreeOf(f)), false, "no worktree is created");
  assert.equal(branchOf(f), "", "no branch is created");
}

test("prepare refuses a different Issue even when its content matches", () => {
  const f = fixture();
  for (const change of [
    { url: "https://github.com/other/repo/issues/42" },
    { number: 43 },
    { url: undefined },
  ]) {
    fakeGh(f, { ...ISSUE_REPLY, ...change });
    assertStopped(prepare(f), "issue-unreadable");
    assertNothingCreated(f);
  }
});

test("prepare stops with issue-unreadable when gh cannot read the Issue", () => {
  const f = fixture();
  fakeGh(f, null);
  assertStopped(prepare(f), "issue-unreadable");
});

test("prepare stops with issue-not-open when the Issue is closed", () => {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, state: "CLOSED" });
  assertStopped(prepare(f), "issue-not-open");
});

test("prepare stops with issue-untyped when the title has no type prefix", () => {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, title: "[Idea] launch the worktree" });
  assertStopped(prepare(f), "issue-untyped");
});

test("prepare stops with no-description when the title gives fewer than 2 English words and no --description is passed", () => {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, title: "[Bug] launch が止まる" });
  const plan = assertSucceeded(
    run(f, ["start", String(ISSUE), "--repo", f.repo]),
  );
  assert.deepEqual(plan.required_flags, ["--description"]);
  assertStopped(prepare(f), "no-description");
  assert.equal(prepare(f, { description: "launch-stops" }).status, 0);
});

test("prepare stops with fetch-failed when origin has no branch of the default branch name", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY, {
    ...REPO_REPLY,
    defaultBranchRef: { name: "missing" },
  });
  assertStopped(prepare(f), "fetch-failed");
  assertNothingCreated(f);
});

test("prepare stops with gh-host when GH_HOST points at another host, even when gh fails", () => {
  for (const ghWorks of [true, false]) {
    const f = fixture();
    if (!ghWorks) fakeGh(f, null);
    const out = assertStopped(
      prepareWithHost(f, " ghe.example.com "),
      "gh-host",
    );
    assert.equal(
      out.detail,
      "GH_HOST points at ghe.example.com. launch.ts handles only github.com.",
    );
    assertNothingCreated(f);
  }
});

test("prepare succeeds when GH_HOST is github.com or only whitespace", () => {
  for (const host of ["github.com", "  "]) {
    const f = fixture();
    const result = prepareWithHost(f, host);
    assert.equal(result.status, 0, `${host}: ${result.stdout}${result.stderr}`);
  }
});

test("prepare records the same repository when the origin URLs name it in https, scp-like ssh, or ssh form", () => {
  for (const url of [
    "https://github.com/owner/repo",
    "git@github.com:owner/repo.git",
    "ssh://git@github.com/owner/repo.git",
  ]) {
    const f = fixture();
    fakeGit(f, remotesOf("origin", url));
    const result = prepare(f);
    assert.equal(result.status, 0, `${url}: ${result.stdout}${result.stderr}`);
    assert.equal(launchRecord(worktreeOf(f)).repository, "owner/repo", url);
  }
});

test("prepare stops with remote-mismatch when origin is missing, is not on github.com, or has fetch and push URLs naming different repositories", () => {
  const cases: Record<string, string | null> = {
    "fetch URL names another repo": remotesOf(
      "origin",
      "https://github.com/other/repo.git",
      "https://github.com/owner/repo.git",
    ),
    "push URL names another repo": remotesOf(
      "origin",
      "https://github.com/owner/repo.git",
      "https://github.com/other/repo.git",
    ),
    "URL names another host": remotesOf(
      "origin",
      "https://example.com/owner/repo.git",
    ),
    "URL is a directory path": remotesOf("origin", "/tmp/launch-origin.git"),
    "the remote has no push line":
      "origin\thttps://github.com/owner/repo.git (fetch)\n",
    "only another remote is listed": remotesOf(
      "upstream",
      "https://github.com/owner/repo.git",
    ),
    "git remote -v exits 1": null,
  };
  for (const [name, remotes] of Object.entries(cases)) {
    const f = fixture();
    fakeGit(f, remotes);
    const out = assertStopped(prepare(f), "remote-mismatch");
    assert.equal(
      out.detail,
      `The fetch and push URLs of remote origin in ${f.repo} do not all point at one repository on github.com. Fix the remote.`,
      name,
    );
    assertNothingCreated(f);
  }
});

test("prepare stops with remote-mismatch even when gh fails", () => {
  const f = fixture();
  fakeGh(f, null);
  fakeGit(f, remotesOf("origin", "https://example.com/owner/repo.git"));
  assertStopped(prepare(f), "remote-mismatch");
});

test("prepare stops with repo-unreadable when gh cannot read the repository but can read the Issue", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY, null);
  const out = assertStopped(prepare(f), "repo-unreadable");
  assert.ok(
    String(out.detail).startsWith(
      "gh could not read the repository owner/repo: ",
    ),
    String(out.detail),
  );
  assert.match(String(out.detail), /not found/);
  assertNothingCreated(f);
});

test("prepare stops with repo-unreadable when the repository reply has no nameWithOwner", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY, { viewerPermission: "WRITE" });
  assertStopped(prepare(f), "repo-unreadable");
});

test("prepare stops with repo-unreadable and creates nothing when the repository reply has no default branch name", () => {
  for (const defaultBranchRef of [undefined, null, {}, { name: "" }]) {
    const f = fixture();
    fakeGh(f, ISSUE_REPLY, {
      nameWithOwner: "owner/repo",
      viewerPermission: "WRITE",
      defaultBranchRef,
    });
    const out = assertStopped(prepare(f), "repo-unreadable");
    assert.ok(
      String(out.detail).startsWith(
        "gh returned no default branch name for the repository owner/repo: ",
      ),
      String(out.detail),
    );
    assertNothingCreated(f);
  }
});

test("prepare stops with repository-mismatch when GitHub names the repository differently", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY, { ...REPO_REPLY, nameWithOwner: "other/repo" });
  const out = assertStopped(prepare(f), "repository-mismatch");
  assert.equal(
    out.detail,
    "GitHub names the repository other/repo, which differs from owner/repo, the repository that remote origin points at.",
  );
  assertNothingCreated(f);
});

test("prepare stops with no-permission when the gh user cannot push, naming the permission or unknown", () => {
  for (const [reply, shown] of [
    [{ ...REPO_REPLY, viewerPermission: "READ" }, "READ"],
    [
      { nameWithOwner: "owner/repo", defaultBranchRef: { name: "main" } },
      "unknown",
    ],
  ] as const) {
    const f = fixture();
    fakeGh(f, ISSUE_REPLY, reply);
    const out = assertStopped(prepare(f), "no-permission");
    assert.equal(
      out.detail,
      `The permission of the gh user on owner/repo is ${shown}, which cannot push.`,
    );
    assertNothingCreated(f);
  }
});

test("prepare stops with gh-host, remote-mismatch, repo-unreadable, repository-mismatch, or no-permission with action prepare and the issue", () => {
  const cases: [string, (f: Fixture) => SpawnSyncReturns<string>][] = [
    ["gh-host", (f) => prepareWithHost(f, "ghe.example.com")],
    [
      "remote-mismatch",
      (f) => {
        fakeGit(f, remotesOf("origin", "https://example.com/owner/repo.git"));
        return prepare(f);
      },
    ],
    [
      "repo-unreadable",
      (f) => {
        fakeGh(f, ISSUE_REPLY, null);
        return prepare(f);
      },
    ],
    [
      "repository-mismatch",
      (f) => {
        fakeGh(f, ISSUE_REPLY, { ...REPO_REPLY, nameWithOwner: "other/repo" });
        return prepare(f);
      },
    ],
    [
      "no-permission",
      (f) => {
        fakeGh(f, ISSUE_REPLY, { ...REPO_REPLY, viewerPermission: "READ" });
        return prepare(f);
      },
    ],
  ];
  for (const [reason, call] of cases) {
    const out = assertStopped(call(fixture()), reason);
    assert.equal(out.action, "prepare", reason);
    assert.equal(out.issue, ISSUE, reason);
  }
});

test("prepare succeeds when the gh user has ADMIN or MAINTAIN permission", () => {
  for (const viewerPermission of ["ADMIN", "MAINTAIN"]) {
    const f = fixture();
    fakeGh(f, ISSUE_REPLY, { ...REPO_REPLY, viewerPermission });
    const result = prepare(f);
    assert.equal(
      result.status,
      0,
      `${viewerPermission}: ${result.stdout}${result.stderr}`,
    );
  }
});

test("prepare does not fetch when the publish target check stops it", () => {
  const f = fixture();
  const before = git(f.repo, "rev-parse", "refs/remotes/origin/main");
  const other = join(f.root, "other");
  git(f.root, "clone", "-q", f.origin, other);
  commitFile(other, "NEW.md", "new\n");
  git(other, "push", "-q", "origin", "main");
  assert.notEqual(git(other, "rev-parse", "HEAD"), before);
  fakeGh(f, ISSUE_REPLY, { ...REPO_REPLY, viewerPermission: "READ" });
  assertStopped(prepare(f), "no-permission");
  assert.equal(git(f.repo, "rev-parse", "refs/remotes/origin/main"), before);
});

test("prepare stops with branch-exists when the branch is already local", () => {
  const f = fixture();
  git(f.repo, "branch", `feat/${ISSUE}-publish-gate-ts`);
  assertStopped(prepare(f), "branch-exists", "start");
});

test("prepare refuses an unregistered candidate when the worktree directory is already there", () => {
  const f = fixture();
  mkdirSync(worktreeOf(f), { recursive: true });
  assertStopped(prepare(f), "confirmation-mismatch");
});

test("prepare stops with worktree-failed when git cannot create the worktree", () => {
  const f = fixture();
  writeFileSync(dirname(worktreeOf(f)), "a file, not a directory\n");
  assertStopped(prepare(f), "worktree-failed");
});

test("prepare stops with submodule-failed when git cannot fetch the submodule, leaves the worktree and branch, and records no launch.json", () => {
  const f = fixtureWithSubmodule();
  const out = assertStopped(prepare(f), "submodule-failed");
  const worktree = worktreeOf(f);
  assert.ok(existsSync(worktree), "the worktree is left");
  assert.equal(
    branchOf(f).replace(/^[*+ ]+/, ""),
    `feat/${ISSUE}-publish-gate-ts`,
  );
  assert.ok(
    String(out.detail).includes(worktree),
    "the detail names where the worktree is left",
  );
  assert.ok(
    String(out.detail).includes(
      "git submodule update --init --recursive exited",
    ),
    String(out.detail),
  );
  assert.ok(!existsSync(launchPathOf(f)), "launch.json is not recorded");
});

type PackageManager = "bun" | "npm";

const LOCK_ONLY: Record<PackageManager, string[]> = {
  bun: ["install", "--lockfile-only"],
  npm: ["install", "--package-lock-only"],
};

function writePackage(
  dir: string,
  name: string,
  dependencies: Record<string, string> = {},
): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({ name, version: "1.0.0", dependencies })}\n`,
  );
}

function fixtureWithLockfile(
  manager: PackageManager,
  inLockfile = true,
): Fixture {
  const f = fixture();
  writePackage(join(f.repo, "dep"), "dep");
  writePackage(f.repo, "app", { dep: "file:./dep" });
  writeFileSync(join(f.repo, ".gitignore"), "node_modules\n");
  const locked = spawnSync(manager, LOCK_ONLY[manager], {
    cwd: f.repo,
    env: isolatedEnv(),
    encoding: "utf8",
  });
  assert.equal(locked.status, 0, locked.stderr);
  if (!inLockfile) {
    writePackage(join(f.repo, "extra"), "extra");
    writePackage(f.repo, "app", { dep: "file:./dep", extra: "file:./extra" });
  }
  git(f.repo, "add", "-A");
  git(f.repo, "commit", "-q", "-m", "add package");
  git(f.repo, "push", "-q", "origin", "main");
  return f;
}

for (const [manager, lockfile] of [
  ["bun", "bun.lock"],
  ["npm", "package-lock.json"],
] as const) {
  test(`prepare installs the dependencies from ${lockfile} into the worktree, leaves its status clean, and records launch.json`, () => {
    const f = fixtureWithLockfile(manager);
    const result = prepare(f);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputOf(result).ok, true);
    const worktree = worktreeOf(f);
    assert.ok(
      existsSync(join(worktree, lockfile)),
      `the worktree has ${lockfile}`,
    );
    assert.ok(
      existsSync(join(worktree, "node_modules", "dep", "package.json")),
      "the dependency is installed",
    );
    assert.equal(git(worktree, "status", "--porcelain"), "");
    assert.ok(existsSync(launchPathOf(f)), "launch.json is recorded");
  });
}

for (const [manager, lockfile, command] of [
  ["bun", "bun.lock", "bun install --frozen-lockfile --ignore-scripts exited"],
  ["npm", "package-lock.json", "npm ci --ignore-scripts exited"],
] as const) {
  test(`prepare stops with install-failed when package.json has a dependency missing from ${lockfile}, leaves the worktree and branch, and records no launch.json`, () => {
    const f = fixtureWithLockfile(manager, false);
    const out = assertStopped(prepare(f), "install-failed");
    const worktree = worktreeOf(f);
    assert.ok(existsSync(worktree), "the worktree is left");
    assert.equal(
      branchOf(f).replace(/^[*+ ]+/, ""),
      `feat/${ISSUE}-publish-gate-ts`,
    );
    assert.ok(
      String(out.detail).includes(worktree),
      "the detail names where the worktree is left",
    );
    assert.ok(String(out.detail).includes(command), String(out.detail));
    assert.ok(!existsSync(launchPathOf(f)), "launch.json is not recorded");
  });
}

test("prepare records issue_digest as the sha256 of the title, body, and state that gh returned", () => {
  const f = fixture();
  const reply = {
    ...ISSUE_REPLY,
    url: "https://github.com/Owner/Repo/issues/42",
    body: '本文 with "quotes"\nand lines',
  };
  fakeGh(f, reply);
  assert.equal(prepare(f).status, 0);
  const digest = launchRecord(worktreeOf(f)).issue_digest;
  assert.equal(digest, digestOf(reply));
  assert.match(String(digest), /^[0-9a-f]{64}$/);
});

test("prepare rejects an empty Issue body before creating a worktree", () => {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, body: " \n" });
  assertStopped(prepare(f), "issue-empty");
  assertNothingCreated(f);
});

test("preflight reports the check command from the base, never from uncommitted files", () => {
  const f = fixture();
  const check = () =>
    outputOf(run(f, { action: "preflight", repo: f.repo })).check;
  const manifest = JSON.stringify({ scripts: { "check:feedback": "exit 1" } });
  writeFileSync(join(f.repo, "package.json"), manifest);
  writeFileSync(join(f.repo, "bun.lock"), "");
  assert.equal(check(), null);
  commitToBase(f, { "package.json": manifest });
  assert.equal(check(), null);
  commitToBase(f, { "package-lock.json": "{}" });
  assert.deepEqual(check(), ["npm", "run", "check:feedback"]);
  commitToBase(f, { "bun.lock": "" });
  assert.deepEqual(check(), ["bun", "run", "check:feedback"]);
  commitToBase(f, { "package.json": "{}" });
  assert.equal(check(), null);
  assertNothingCreated(f);
});

test("preflight reads the fetched default branch, and prepare refuses a different base", () => {
  const f = fixture();
  const inspect = () => run(f, { action: "preflight", repo: f.repo });
  assert.equal(run(f, ["start", "42", "--repo", ""]).status, 2);
  writeFileSync(join(f.repo, "playwright.config.ts"), "local");
  const first = inspect();
  assert.equal(first.status, 0, first.stderr);
  const before = outputOf(first);
  assert.equal(before.playwright, undefined);
  assert.equal(before.base, git(f.origin, "rev-parse", "main"));
  assert.equal(before.repo, git(f.repo, "rev-parse", "--show-toplevel"));
  assertNothingCreated(f);
  commitToBase(f, { "web/playwright.config.mjs": "export default {}" });
  const start = (base: string) =>
    run(f, { action: "prepare", repo: f.repo, issue: ISSUE, base });
  assertStopped(start(String(before.base)), "base-changed", "start");
  assertNothingCreated(f);
  const after = outputOf(inspect());
  assert.equal(after.playwright, undefined);
  assert.equal(after.base, git(f.origin, "rev-parse", "main"));
  assert.equal(outputOf(start(String(after.base))).base, after.base);
});

test("a fetch of another branch cannot replace the default branch inspected by preflight", () => {
  const f = fixture();
  const main = git(f.repo, "rev-parse", "main");
  git(f.repo, "switch", "-c", "other");
  commitFile(f.repo, "playwright.config.ts", "other");
  git(f.repo, "push", "-q", "origin", "other");
  interceptGit(
    f,
    `if [ "$3" = fetch ]; then
  PATH=\${PATH#*:}
  git "$@" && git fetch origin other
  exit $?
fi`,
  );
  const result = run(f, { action: "preflight", repo: f.repo });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(outputOf(result).base, main);
  assert.equal(outputOf(result).playwright, undefined);
});
