/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/publish.ts", import.meta.url));
const branch = "refactor/sweep-dead";
const title = "[Chore] dead 1";
const body = "Removed unused code.\nTests passed.";
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const privateText = "LOCAL-ONLY";

const fakeGh = `#!/usr/bin/env bun
const { readFileSync, appendFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { MODE, STORE, BARE, REPO = "team/project", ID = "R1" } = process.env;
const [command, ...args] = process.argv.slice(2);
const pulls = readFileSync(STORE, "utf8").trim().split("\\n").filter(Boolean).map(JSON.parse);
const endpoint = "repos/" + REPO + "/pulls";
const output = (value) => console.log(JSON.stringify(value));
if (command === "repo") {
  const url = "https://" + (process.env.GH_REPO || "github.com/" + REPO);
  const fields = args[args.indexOf("--json") + 1].split(",");
  output({ nameWithOwner: REPO, id: ID, defaultBranchRef: { name: process.env.DEFAULT_BRANCH }, url: fields.includes("url") ? url : undefined });
} else if (command !== "api" || args[args.indexOf("--hostname") + 1] !== "github.com") process.exit(2);
else if (args.includes("GET") && args.includes(endpoint)) {
  output(MODE === "unknown-list" ? { message: "unknown" } : pulls.filter(pr => args.includes("head=team:" + pr.head.ref) && pr.state === "open"));
} else if (args.includes("POST") && args.includes(endpoint)) {
  const data = JSON.parse(readFileSync(0, "utf8"));
  const number = pulls.length + 1;
  const repo = { full_name: REPO };
  const sha = execFileSync("git", ["--git-dir", BARE, "rev-parse", data.head], { encoding: "utf8" }).trim();
  const urlRepo = MODE === "wrong-url-repo" ? "another/project" : REPO;
  const pr = { ...data, number, html_url: "https://github.com/" + urlRepo + "/pull/" + number,
    state: "open", base: { repo, ref: data.base }, head: { repo, ref: data.head, sha } };
  appendFileSync(STORE, JSON.stringify(pr) + "\\n");
  if (MODE === "disconnect") process.exit(1);
  output(pr);
} else if (args.includes(endpoint + "/" + pulls.length)) {
  const pr = pulls.at(-1);
  if (MODE === "url") pr.html_url += "0";
  if (MODE === "base-repo") pr.base.repo.full_name = "another/project";
  if (MODE === "branch") pr.head.ref += "-other";
  if (MODE === "closed") pr.state = "closed";
  if (MODE === "title") pr.title += " changed";
  if (MODE === "head") pr.head.sha = "wrong";
  if (MODE === "base") pr.base.ref = "wrong";
  if (MODE === "fork") pr.head.repo.full_name = "fork/project";
  if (MODE === "draft") pr.draft = false;
  if (MODE === "body") pr.body += "extra";
  output(pr);
} else process.exit(2);
`;

function initialize(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "sweep-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "work");
  let cwd = source;
  const bare = join(dir, "origin.git");
  const store = join(dir, "pulls");
  const file = join(dir, "body");
  mkdirSync(cwd);
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: dir, PATH: dir + ":" + process.env.PATH, STORE: store, BARE: bare,
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_SSH_VARIANT: "ssh",
    GIT_SSH_COMMAND: "fake-ssh", GH_HOST: "github.com", DEFAULT_BRANCH: "main", REPO: "team/project", ID: "R1", MODE: "",
  };
  for (const key of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GH_REPO"]) delete env[key];
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trimEnd();
  const remote = (...args: string[]) => git("--git-dir", bare, ...args);
  const write = (path: string, text: string) => writeFileSync(join(cwd, path), text);
  const hook = (name: string, text: string) => writeFileSync(join(source, ".git/hooks", name), "#!/bin/sh\n" + text + "\n", { mode: 0o755 });
  writeFileSync(join(dir, "gh"), fakeGh, { mode: 0o755 });
  writeFileSync(join(dir, "fake-ssh"), `#!/bin/sh
case "$*" in
  *git-upload-pack*)
    if [ "$MODE" = "lookup-failed" ] && git --git-dir="$BARE" show-ref --verify --quiet refs/heads/${branch}; then
      exit 1
    fi
    exec git-upload-pack "$BARE" ;;
  *git-receive-pack*) exec git-receive-pack "$BARE" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  writeFileSync(store, "");
  writeFileSync(file, body);
  const pulls = () => readFileSync(store, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  git("init", "-b", "main");
  git("config", "user.name", "Sweep");
  git("config", "user.email", "test@example.org");
  mkdirSync(join(cwd, "src"));
  for (const path of ["src/[id].ts", "src/i.ts", "old", "deleted", "mode"]) write(path, "before\n");
  git("add", ".");
  git("commit", "-m", "initial");
  git("commit", "--allow-empty", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("clone", "--bare", ".", bare);
  git("remote", "add", "origin", "git@github.com:team/project.git");
  git("switch", "-c", "other");
  write("src/i.ts", privateText);
  git("add", "src/i.ts");
  write("src/i.ts", privateText + " unstaged");
  write("private", privateText);
  const sourceGit = (...args: string[]) => git("-C", source, "--no-replace-objects", "--no-optional-locks", ...args);
  const local = () => [
    sourceGit("branch", "--show-current"), sourceGit("rev-parse", "HEAD"), sourceGit("status", "--short", "-uall"),
    readFileSync(join(source, ".git/index")), readFileSync(join(source, "src/i.ts"), "utf8"),
    readFileSync(join(source, "src/[id].ts"), "utf8"), readFileSync(join(source, "private"), "utf8"),
  ];
  const originalTree = sourceGit("write-tree");
  const original = local();
  const runAt = (path: string, ...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd: path, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const run = (...args: string[]) => runAt(join(args[0] === "start" ? source : cwd, "src"), ...args);
  function cli(code: number, ...args: string[]) {
    const result = run(...args);
    assert.equal(result.status, code, result.stderr + result.stdout);
    assert.equal(result.stdout.trim().split("\n").length, 1);
    const value = JSON.parse(result.stdout);
    assert.equal(value.ok, code === 0);
    if (code) assert.ok(value.reason && value.detail && value.stage);
    return value;
  }
  let target = "";
  function begin(requested = branch) {
    const result = cli(0, "start", requested);
    cwd = result.worktree;
    target = result.target;
    assert.deepEqual(local(), original);
    assert.equal(git("status", "--porcelain", "-uall"), "");
    assert.equal(readFileSync(join(cwd, "src/i.ts"), "utf8"), "before\n");
    return result;
  }
  function prepare(...files: string[]): string[] {
    const { tree } = cli(0, "tree", target, base, ...files);
    return ["publish", target, base, tree, title, file, digest(body), ...files];
  }
  function untouched() {
    assert.equal(remote("branch", "--list", "refactor/*"), "");
    assert.deepEqual(pulls(), []);
    assert.deepEqual(local(), original);
  }
  return { get cwd() { return cwd; }, source, sourceGit, originalTree, begin, runAt, git, remote, hook, write, base, env, file, store, local, original, run, cli, prepare, untouched, pulls };
}

function setup(t: TestContext, requested = branch) {
  const f = initialize(t);
  f.begin(requested);
  f.write("src/[id].ts", "after\n");
  return f;
}

test("the initial inspection records dirty files without refreshing the original index", (t) => {
  const f = initialize(t);
  const old = new Date("2001-01-01T00:00:00Z");
  utimesSync(join(f.source, "mode"), old, old);
  const index = join(f.source, ".git/index");
  const before = readFileSync(index);
  const inspection = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8").match(/^1\. `git ([^`]+)`/m);
  assert.ok(inspection);
  assert.equal(f.git(...inspection[1].split(" ")), "MM src/i.ts\n?? private");
  assert.deepEqual(readFileSync(index), before);
});

test("the initial inspection excludes hidden tracked edits without changing the original index", (t) => {
  const f = initialize(t);
  f.git("update-index", "--assume-unchanged", "mode");
  f.git("update-index", "--skip-worktree", "old");
  f.write("mode", "hidden");
  f.write("old", "hidden");
  const index = join(f.source, ".git/index");
  const before = readFileSync(index);
  assert.equal(f.git("--no-optional-locks", "status", "--porcelain", "-uall"), "MM src/i.ts\n?? private");
  const inspection = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8").match(/^1\. .*`git ([^`]*ls-files[^`]*)`/m);
  assert.ok(inspection);
  const entries = f.git(...inspection[1].split(" ")).split("\0");
  const excluded = entries.filter((entry) => /^[a-zS] /.test(entry)).map((entry) => entry.slice(2));
  assert.deepEqual(excluded, ["mode", "old"]);
  assert.deepEqual(readFileSync(index), before);
});

test("a default tip moved by post-commit stops the push and preserves the dedicated commit", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  const previous = f.remote("rev-parse", "main^");
  f.hook("post-commit", `git --git-dir="$BARE" update-ref refs/heads/main ${previous}`);
  const failure = f.cli(1, ...args);
  assert.equal(f.remote("rev-parse", "main"), previous);
  assert.equal(failure.stage, "push");
  assert.equal(failure.commit, f.git("rev-parse", "HEAD"));
  assert.equal(f.git("rev-parse", "HEAD^"), f.base);
  assert.equal(f.git("rev-parse", "HEAD^{tree}"), args[3]);
  f.untouched();
});

test("a reviewed executable bit reaches the remote even with core.fileMode disabled", (t) => {
  const f = setup(t);
  f.git("config", "core.fileMode", "false");
  chmodSync(join(f.cwd, "mode"), 0o755);
  const args = f.prepare("[id].ts", "../mode");
  assert.match(f.git("ls-tree", args[3], "mode"), /^100755 /);
  const result = f.cli(0, ...args);
  assert.match(f.remote("ls-tree", result.commit, "mode"), /^100755 /);
  assert.equal(f.git("config", "core.fileMode"), "false");
  assert.deepEqual(f.local(), f.original);
});

test("start detects a tracked checkout edit hidden by assume-unchanged", (t) => {
  const f = initialize(t);
  f.hook("post-checkout", "git update-index --assume-unchanged mode && echo hidden > mode");
  const failure = f.cli(1, "start", branch);
  assert.equal(failure.stage, "worktree");
  assert.equal(readFileSync(join(failure.worktree, "mode"), "utf8"), "hidden\n");
  f.untouched();
});

test("publish rejects an unlisted tracked edit hidden after the tree was checked", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  f.git("update-index", "--assume-unchanged", "src/i.ts");
  f.write("src/i.ts", privateText);
  assert.equal(f.git("status", "--porcelain", "-uall"), " M src/[id].ts");
  const index = join(f.git("rev-parse", "--absolute-git-dir"), "index");
  const before = readFileSync(index);
  assert.equal(f.cli(1, ...args).stage, "preflight");
  assert.deepEqual(readFileSync(index), before);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  f.untouched();
});

test("tree rejects a directory even when all changed files are listed", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  const failure = f.cli(1, "tree", args[1], f.base, "[id].ts", ".");
  assert.match(failure.detail, /Expected a repository file/);
});

test("keeps the original and dedicated worktrees after zero fixes", (t) => {
  const f = initialize(t);
  const result = f.begin();
  assert.equal(f.git("branch", "--show-current"), branch);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(result.worktree, realpathSync.native(f.cwd));
  assert.ok(f.sourceGit("worktree", "list", "--porcelain").includes("worktree " + f.cwd + "\n"));
  assert.equal(join(f.cwd, ".."), join(realpathSync.native(f.source), ".."));
  f.untouched();
});

test("an unexpected checkout change stops start and remains in the new worktree", (t) => {
  const f = initialize(t);
  f.hook("post-checkout", "echo unexpected > extra");
  const failure = f.cli(1, "start", branch);
  assert.equal(failure.stage, "worktree");
  assert.equal(failure.branch, branch);
  assert.equal(readFileSync(join(failure.worktree, "extra"), "utf8"), "unexpected\n");
  assert.equal(f.git("rev-parse", branch), f.base);
  f.untouched();
});

test("rejects a reviewed body stored in the original checkout", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  args[5] = join(f.source, "private");
  args[6] = digest(privateText);
  const failure = f.cli(1, ...args);
  assert.match(failure.detail, /outside repository/);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  f.untouched();
});

test("refuses Git overrides before any operation, including the original index", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  const gitDir = join(f.source, ".git");
  const overrides = { GIT_INDEX_FILE: join(gitDir, "index"), GIT_WORK_TREE: f.source, GIT_DIR: gitDir, GIT_COMMON_DIR: gitDir };
  for (const [name, value] of Object.entries(overrides)) {
    f.env[name] = value;
    for (const argv of [["start", branch], ["tree", args[1], f.base, "[id].ts"], args]) {
      const failure = f.cli(1, ...argv);
      assert.ok(failure.detail.includes(name));
    }
    delete f.env[name];
    assert.equal(f.git("branch", "--list", "refactor/*"), "* " + branch);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    f.untouched();
  }
});

test("rejects the source checkout, another worktree and a different branch at BASE", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  const other = f.cli(0, "start", branch);
  assert.notEqual(other.worktree, f.cwd);
  assert.equal(other.branch, branch + "-2");
  f.git("switch", "-c", "refactor/sweep-tests");
  f.git("-C", other.worktree, "switch", branch);
  writeFileSync(join(other.worktree, "src/[id].ts"), "after\n");
  for (const path of [f.source, other.worktree, f.cwd]) {
    for (const argv of [["tree", args[1], f.base, "[id].ts"], args]) {
      const result = f.runAt(join(path, "src"), ...argv);
      assert.equal(result.status, 1, result.stdout);
      assert.equal(JSON.parse(result.stdout).worktree, realpathSync.native(path));
    }
    assert.equal(f.git("-C", path, "rev-parse", "HEAD"), f.base);
  }
  f.untouched();
});

for (const field of ["worktree", "branch", "id"] as const) {
  test("tree and publish bind the TARGET field " + field, (t) => {
    const f = setup(t);
    const args = f.prepare("[id].ts");
    const identity = { repository: "team/project", id: "R1", defaultBranch: "main", base: f.base, worktree: f.cwd, branch };
    assert.equal(args[1], digest(JSON.stringify(identity)));
    const alternate = { worktree: f.source, branch: branch + "-2", id: "R2" };
    const target = digest(JSON.stringify({ ...identity, [field]: alternate[field] }));
    assert.equal(f.cli(1, "tree", target, f.base, "[id].ts").stage, "tree");
    assert.equal(f.cli(1, "publish", target, ...args.slice(2)).stage, "preflight");
    f.untouched();
  });
}

test("tree and publish reject a repository ID change after preparation", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  f.env.ID = "R2";
  assert.equal(f.cli(1, "tree", args[1], f.base, "[id].ts").stage, "tree");
  assert.equal(f.cli(1, ...args).stage, "preflight");
  f.untouched();
});

for (const change of ["tracked", "untracked", "staged", "index-only"]) {
  test("tree and publish reject an unlisted " + change + " change in the dedicated worktree", (t) => {
    const f = setup(t);
    const args = f.prepare("[id].ts");
    f.write(change === "untracked" ? "private" : "src/i.ts", privateText);
    if (change === "staged" || change === "index-only") f.git("add", "src/i.ts");
    if (change === "index-only") {
      f.write("src/i.ts", "before\n");
      assert.equal(f.git("diff", "HEAD", "--", "src/i.ts"), "");
      assert.equal(f.git("show", ":src/i.ts"), privateText);
    }
    const state = f.git("status", "--porcelain", "-uall");
    const index = f.git("ls-files", "--stage");
    for (const argv of [["tree", args[1], f.base, "[id].ts"], args]) {
      const failure = f.cli(1, ...argv);
      assert.equal(failure.stage, argv[0] === "tree" ? "tree" : "preflight");
      assert.equal(failure.worktree, f.cwd);
      assert.equal(failure.branch, branch);
      assert.match(failure.detail, /Unlisted change/);
      assert.equal(f.git("status", "--porcelain", "-uall"), state);
      assert.equal(f.git("ls-files", "--stage"), index);
      assert.equal(f.git("rev-parse", "HEAD"), f.base);
    }
    f.untouched();
  });
}

test("ignored dependencies stay outside the checked and published tree", (t) => {
  const f = setup(t);
  writeFileSync(join(f.source, ".git/info/exclude"), "/dependencies\n");
  f.write("dependencies", privateText);
  const args = f.prepare("[id].ts");
  assert.equal(f.cli(0, "tree", args[1], f.base, "[id].ts").tree, args[3]);
  const result = f.cli(0, ...args);
  assert.equal(f.remote("diff", "--name-only", f.base, result.commit), "src/[id].ts");
  assert.deepEqual(f.local(), f.original);
});

test("push.followTags leaves a reachable annotated tag local when publishing a draft", (t) => {
  const f = setup(t);
  f.git("config", "push.followTags", "true");
  f.git("tag", "-a", "local-only", "-m", "private", f.base);
  const tag = f.git("rev-parse", "refs/tags/local-only");
  const result = f.run(...f.prepare("[id].ts"));
  assert.equal(f.remote("tag", "--list", "local-only"), "", result.stdout);
  assert.equal(f.git("rev-parse", "refs/tags/local-only"), tag);
  assert.equal(result.status, 0, result.stdout);
  const { commit } = JSON.parse(result.stdout);
  assert.equal(f.remote("rev-parse", "refs/heads/" + branch), commit);
  assert.equal(f.pulls().length, 1);
  assert.equal(f.pulls()[0].draft, true);
});

test("publishes one reviewed commit and draft from another branch, preserving unrelated work and existing refs", (t) => {
  const f = initialize(t);
  f.git("branch", branch);
  f.remote("branch", branch + "-2");
  const other = { head: { ref: "other" }, state: "open", body: privateText };
  writeFileSync(f.store, JSON.stringify(other) + "\n");
  const started = f.begin();
  f.write("src/[id].ts", "after\n");
  renameSync(join(f.cwd, "old"), join(f.cwd, "new name"));
  rmSync(join(f.cwd, "deleted"));
  f.write("added", "new");
  chmodSync(join(f.cwd, "mode"), 0o755);
  const identity = { repository: "team/project", id: "R1", defaultBranch: "main", base: f.base, worktree: f.cwd, branch: branch + "-3" };
  assert.deepEqual(started, { ok: true, ...identity, target: digest(JSON.stringify(identity)) });
  const args = f.prepare("[id].ts", "../old", "../new name", "../added", "../deleted", "../mode");
  assert.deepEqual(f.local(), f.original);
  assert.equal(f.git("diff", "--cached", "--name-only"), "");
  f.hook("pre-commit", 'echo changed > "../body"');
  const result = f.cli(0, ...args);
  const name = branch + "-3";
  const commit = f.remote("rev-parse", name);
  assert.deepEqual(result, { ok: true, created: true, worktree: f.cwd, branch: name, commit, url: "https://github.com/team/project/pull/2" });
  assert.equal(f.git("rev-parse", branch), f.base);
  assert.equal(f.remote("rev-parse", branch + "-2"), f.base);
  assert.equal(f.remote("show", "-s", "--format=%P %T", commit), f.base + " " + args[3]);
  assert.equal(f.remote("show", "-s", "--format=%B", commit), title + "\n\n" + body);
  assert.equal(readFileSync(f.file, "utf8"), "changed\n");
  assert.equal(f.remote("ls-tree", "-r", "--name-only", commit), "added\nmode\nnew name\nsrc/[id].ts\nsrc/i.ts");
  assert.match(f.remote("ls-tree", commit, "mode"), /^100755 /);
  for (const [path, value] of [["src/[id].ts", "after"], ["src/i.ts", "before"], ["new name", "before"], ["added", "new"]]) {
    assert.equal(f.remote("show", commit + ":" + path), value);
  }
  assert.deepEqual(f.local(), f.original);
  const prs = f.pulls();
  assert.equal(prs.length, 2);
  assert.deepEqual(prs[0], other);
  assert.deepEqual([prs[1].draft, prs[1].head.ref, prs[1].base.ref, prs[1].title, prs[1].body], [true, name, "main", title, body]);
  assert.doesNotMatch(JSON.stringify(prs[1]), /LOCAL-ONLY/);
});

for (const prefix of ["bUg", "cHoRe", "dOcS", "FeAtUrE"]) {
  test("preserves the mixed-case subject prefix " + prefix + " in the commit and draft", (t) => {
    const f = setup(t);
    const args = f.prepare("[id].ts");
    const subject = `[${prefix}] dead 1`;
    args[4] = subject;
    const result = f.cli(0, ...args);
    assert.equal(f.remote("show", "-s", "--format=%s", result.commit), subject);
    assert.equal(f.pulls()[0].title, subject);
  });
}

for (const lens of ["async", "state", "modules", "defense", "dead", "tests", "suppressions", "races"]) {
  test("publishes the documented lens " + lens + " on its own branch and draft", (t) => {
    const requested = "refactor/sweep-" + lens;
    const f = setup(t, requested);
    const args = f.prepare("[id].ts");
    args[4] = `[Chore] ${lens} 1`;
    const result = f.cli(0, ...args);
    assert.equal(result.branch, requested);
    assert.equal(f.remote("rev-parse", "refs/heads/" + requested), result.commit);
    const pulls = f.pulls();
    assert.equal(pulls.length, 1);
    assert.equal(pulls[0].head.ref, requested);
    assert.equal(pulls[0].head.sha, result.commit);
    assert.equal(pulls[0].draft, true);
  });
}

for (const requested of ["refactor/sweep-unknown", "refactor/sweep-dead-99"]) {
  test("rejects an unlisted or numbered lens before creating " + requested, (t) => {
    const f = initialize(t);
    const result = f.run("start", requested);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /usage/i);
    assert.equal(f.git("branch", "--list", "refactor/*"), "");
    assert.equal(f.git("branch", "--show-current"), "other");
    f.untouched();
  });
}

test("rejects an unreadable body path even when collapsing a symlink and .. would find the reviewed body", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  const link = join(f.cwd, "..", "link");
  symlinkSync(join(f.cwd, "src"), link, "dir");
  args[5] = link + "/../body";
  assert.throws(() => realpathSync.native(args[5]), { code: "ENOENT" });
  assert.equal(digest(readFileSync(join(link, "..", "body"))), args[6]);
  assert.equal(f.cli(1, ...args).stage, "preflight");
  assert.equal(f.git("branch", "--list", "refactor/*"), "* " + branch);
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

test("rejects invalid UTF-8 even when decoded text or the raw digest matches", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  const reviewed = body + "\ufffd";
  const invalid = Buffer.concat([Buffer.from(body), Buffer.from([0xff])]);
  assert.equal(invalid.toString("utf8"), reviewed);
  assert.notEqual(digest(invalid), digest(reviewed));
  writeFileSync(f.file, invalid);
  for (const hash of [digest(reviewed), digest(invalid)]) {
    args[6] = hash;
    assert.equal(f.cli(1, ...args).stage, "preflight");
  }
  assert.equal(f.git("branch", "--list", "refactor/*"), "* " + branch);
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

test("rejects incomplete or extra arguments before starting an operation", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  for (const argv of [[], ["start"], ["start", branch, "extra"], ["tree", args[1], f.base], args.slice(0, -1)]) {
    const result = f.run(...argv);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /usage/i);
  }
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

test("tree rejects directories and paths outside the worktree", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  for (const path of [".", "..", f.file]) f.cli(1, "tree", args[1], f.base, path);
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

test("rejects an invalid subject before staging", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  args[4] = "[Fix] dead 1";
  assert.equal(f.cli(1, ...args).stage, "preflight");
  assert.equal(f.git("diff", "--cached", "--name-only"), "");
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

test("rejects a body inside the worktree even when ignored", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  writeFileSync(join(f.source, ".git/info/exclude"), "/body\n");
  f.write("body", body);
  args[5] = "../body";
  assert.match(f.cli(1, ...args).detail, /outside repository/);
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

test("rejects a changed body or reviewed file before staging", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  writeFileSync(f.file, "changed");
  f.cli(1, ...args);
  writeFileSync(f.file, body);
  f.write("src/[id].ts", "after\nextra");
  f.cli(1, ...args);
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

test("malformed publish identifiers are usage errors and valid mismatches stop in preflight", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  for (const index of [1, 2, 3, 6]) {
    const changed = [...args];
    changed[index] = "invalid";
    const result = f.run(...changed);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /usage/i);
    changed[index] = "0".repeat(args[index].length);
    assert.equal(f.cli(1, ...changed).stage, "preflight");
  }
  f.cli(1, "tree", args[1], "0".repeat(f.base.length), "[id].ts");
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

test("stops before commit when HEAD and origin advance together after start", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  f.git("commit", "--allow-empty", "--only", "-m", "advanced");
  f.git("push", "origin", "HEAD:refs/heads/main");
  const advanced = f.git("rev-parse", "HEAD");
  assert.notEqual(advanced, f.base);
  assert.equal(f.remote("rev-parse", "main"), advanced);
  assert.equal(f.cli(1, ...args).stage, "preflight");
  assert.equal(f.git("branch", "--show-current"), branch);
  assert.equal(f.git("branch", "--list", "refactor/*"), "* " + branch);
  assert.equal(f.git("rev-parse", "HEAD"), advanced);
  f.untouched();
});

test("requires attached HEAD at the default tip, even after start", (t) => {
  const f = initialize(t);
  f.git("switch", "--detach");
  f.cli(1, "start", branch);
  f.git("switch", "other");
  f.git("commit", "--allow-empty", "--only", "-m", "ahead");
  f.cli(1, "start", branch);
  f.git("switch", "-c", "behind", "main~1");
  f.cli(1, "start", branch);
  f.git("commit", "--allow-empty", "--only", "-m", "diverged");
  f.cli(1, "start", branch);
  assert.equal(f.git("branch", "--list", "refactor/*"), "");
  assert.equal(f.git("worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
});

test("publishes a draft against the non-main default branch and its tip", (t) => {
  const f = initialize(t);
  const base = "release/stable";
  f.env.DEFAULT_BRANCH = base;
  f.remote("branch", base, f.base);
  f.remote("symbolic-ref", "HEAD", "refs/heads/" + base);
  f.remote("update-ref", "refs/heads/main", f.base + "^");
  assert.equal(f.begin().defaultBranch, base);
  f.write("src/[id].ts", "after\n");
  const result = f.cli(0, ...f.prepare("[id].ts"));
  const pulls = f.pulls();
  assert.equal(pulls.length, 1);
  assert.equal(pulls[0].draft, true);
  assert.equal(pulls[0].base.ref, base);
  assert.equal(pulls[0].head.sha, result.commit);
  assert.equal(f.remote("rev-parse", result.commit + "^"), f.remote("rev-parse", base));
  assert.deepEqual(f.local(), f.original);
});

test("a symbolic default branch mismatch at the same SHA stops start, tree and publish", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  const worktrees = f.git("worktree", "list", "--porcelain");
  f.remote("branch", "alternate", f.base);
  f.remote("symbolic-ref", "HEAD", "refs/heads/alternate");
  assert.equal(f.remote("rev-parse", "HEAD"), f.base);
  assert.equal(f.remote("rev-parse", "main"), f.base);
  const results = [f.run("start", branch), f.run("tree", args[1], f.base, "[id].ts"), f.run(...args)];
  assert.deepEqual(results.map((result) => result.status), [1, 1, 1]);
  assert.deepEqual(results.map((result) => JSON.parse(result.stdout).stage), ["start", "tree", "preflight"]);
  assert.equal(f.git("worktree", "list", "--porcelain"), worktrees);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  f.untouched();
});

test("rejects a changed default tip in the dedicated worktree", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  f.remote("update-ref", "refs/heads/main", f.base + "^");
  f.cli(1, "tree", args[1], f.base, "[id].ts");
  f.cli(1, ...args);
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

for (const state of ["ahead", "detached"]) {
  test("publish rechecks local HEAD when only HEAD is " + state + " after preparation", (t) => {
    const f = setup(t);
    const args = f.prepare("[id].ts");
    if (state === "ahead") f.git("commit", "--allow-empty", "--only", "-m", "ahead");
    else f.git("switch", "--detach");
    const head = f.git("rev-parse", "HEAD");
    if (state === "ahead") assert.notEqual(head, f.base);
    else assert.equal(head, f.base);
    const reply = f.cli(1, ...args);
    assert.equal(reply.stage, "preflight");
    if (state === "ahead") assert.equal(reply.commit, head);
    assert.equal(f.git("rev-parse", "HEAD"), head);
    assert.equal(f.git("branch", "--show-current"), state === "ahead" ? branch : "");
    assert.equal(f.git("branch", "--format=%(refname:short)", "--list", "refactor/*"), branch);
    assert.equal(f.remote("rev-parse", "main"), f.base);
    f.untouched();
  });
}

test("rejects a mismatched fetch URL alone at start and publish even at the same SHA", (t) => {
  const f = initialize(t);
  const intended = f.git("remote", "get-url", "origin");
  f.git("remote", "set-url", "--push", "origin", intended);
  f.begin();
  f.write("src/[id].ts", "after\n");
  const args = f.prepare("[id].ts");
  f.git("remote", "set-url", "origin", "git@github.com:team/other.git");
  assert.equal(f.git("remote", "get-url", "--push", "origin"), intended);
  assert.equal(f.git("ls-remote", "origin", "HEAD"), f.base + "\tHEAD");
  const start = f.run("start", branch);
  const publish = f.run(...args);
  assert.deepEqual([start.status, publish.status], [1, 1]);
  assert.equal(JSON.parse(start.stdout).stage, "start");
  assert.equal(JSON.parse(publish.stdout).stage, "preflight");
  assert.equal(f.git("branch", "--show-current"), branch);
  assert.equal(f.git("branch", "--list", "refactor/*"), "* " + branch);
  f.untouched();
});

test("checks every push destination and binds repository name and ID even at the same SHA", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  f.env.ID = "R2";
  f.cli(1, ...args);
  f.env.ID = "R1";
  f.git("remote", "set-url", "origin", "git@github.com:team/other.git");
  f.cli(1, "start", branch);
  f.env.REPO = "team/other";
  f.cli(1, ...args);
  for (const repo of ["other", "project"]) f.git("remote", "set-url", "--push", "--add", "origin", "git@github.com:team/" + repo + ".git");
  f.cli(1, "start", branch);
  assert.equal(f.git("branch", "--show-current"), branch);
  f.untouched();
});

for (const repo of ["enterprise.example.org/team/project", "github.com/team/other"]) {
  test("rejects a mismatched gh repository URL at start and publish for " + repo, (t) => {
    const f = setup(t);
    delete f.env.GH_HOST;
    const args = f.prepare("[id].ts");
    f.env.GH_REPO = repo;
    const start = f.run("start", branch);
    const publish = f.run(...args);
    assert.deepEqual([start.status, publish.status], [1, 1]);
    assert.equal(JSON.parse(start.stdout).stage, "start");
    assert.equal(JSON.parse(publish.stdout).stage, "preflight");
    assert.equal(f.git("branch", "--show-current"), branch);
    assert.equal(f.git("branch", "--list", "refactor/*"), "* " + branch);
    f.untouched();
  });
}

for (const mapping of [
  `+refs/heads/${branch}:refs/heads/other`,
  "+refs/heads/refactor/*:refs/heads/*",
]) {
  test("protects existing local branches from push tracking via " + mapping, (t) => {
    const f = setup(t);
    f.git("branch", "sweep-dead");
    f.git("config", "--replace-all", "remote.origin.fetch", mapping);
    const failure = f.cli(1, ...f.prepare("[id].ts"));
    assert.equal(f.git("rev-parse", "other"), f.base);
    assert.equal(f.git("rev-parse", "sweep-dead"), f.base);
    assert.equal(failure.stage, "push");
    f.untouched();
  });
}

test("stops before push when the remote tracking ref points to a local branch", (t) => {
  const f = setup(t);
  f.git("symbolic-ref", "refs/remotes/origin/" + branch, "refs/heads/other");
  const failure = f.cli(1, ...f.prepare("[id].ts"));
  assert.equal(failure.stage, "push");
  assert.equal(f.git("rev-parse", "other"), f.base);
  f.untouched();
});

test("staging a reviewed file preserves an unlisted staged parent", (t) => {
  const f = setup(t);
  const args = f.prepare("[id].ts");
  const blob = f.git("rev-parse", ":src/i.ts");
  f.git("rm", "-rf", "--cached", "--", "src");
  f.git("update-index", "--add", "--cacheinfo", "100644," + blob + ",src");
  assert.equal(f.cli(1, ...args).stage, "preflight");
  assert.equal(f.git("rev-parse", ":src"), blob);
  assert.equal(f.remote("branch", "--list", branch), "");
  assert.deepEqual(f.pulls(), []);
});

test("a replacement commit cannot publish an unrelated staged change", (t) => {
  const f = setup(t);
  const replacement = f.git("commit-tree", f.originalTree, "-m", "private replacement");
  f.git("replace", f.base, replacement);
  assert.equal(f.git("show", f.base + ":src/i.ts"), privateText);
  const result = f.cli(0, ...f.prepare("[id].ts"));
  assert.equal(f.remote("diff", "--name-only", f.base, result.commit), "src/[id].ts");
  assert.equal(f.remote("show", result.commit + ":src/i.ts"), "before");
  assert.deepEqual(f.local(), f.original);
});

test("a second push URL reporting up to date stops publication before PR creation", (t) => {
  const f = setup(t);
  for (const url of ["git@github.com:team/project.git", "ssh://git@github.com/team/project.git"]) {
    f.git("remote", "set-url", "--push", "--add", "origin", url);
  }
  const failure = f.cli(1, ...f.prepare("[id].ts"));
  assert.equal(failure.stage, "push");
  assert.equal(f.remote("rev-parse", branch), failure.commit);
  assert.deepEqual(f.pulls(), []);
});

for (const side of ["local", "origin"]) {
  test("skips a branch with an existing child on " + side, (t) => {
    const f = initialize(t);
    const git = side === "local" ? f.git : f.remote;
    const child = branch + "/topic";
    git("branch", child);
    f.begin();
    f.write("src/[id].ts", "after\n");
    const result = f.cli(0, ...f.prepare("[id].ts"));
    assert.equal(result.branch, branch + "-2");
    assert.equal(f.remote("rev-parse", result.branch), result.commit);
    assert.equal(git("rev-parse", child), f.base);
  });

  test("stops when the common parent is a branch on " + side, (t) => {
    const f = initialize(t);
    const git = side === "local" ? f.git : f.remote;
    git("branch", "refactor");
    assert.equal(f.cli(1, "start", branch).stage, "worktree");
    assert.equal(git("rev-parse", "refactor"), f.base);
    assert.equal(f.git("branch", "--show-current"), "other");
    f.untouched();
  });
}

test("publishes a deletion already staged by git rm with no remaining file to add", (t) => {
  const f = initialize(t);
  f.begin();
  f.git("rm", "deleted");
  const result = f.cli(0, ...f.prepare("../deleted"));
  assert.equal(f.remote("diff", "--name-status", f.base, result.commit), "D\tdeleted");
  assert.deepEqual(f.local(), f.original);
  assert.equal(f.git("diff", "--cached", "--name-only"), "");
});

test("publishes both sides of a rename already staged by git mv", (t) => {
  const f = initialize(t);
  f.begin();
  f.git("mv", "old", "new name");
  const args = f.prepare("../old", "../new name");
  const result = f.cli(0, ...args);
  assert.equal(f.remote("rev-parse", branch + "^{tree}"), args[3]);
  assert.equal(f.remote("diff", "--no-renames", "--name-status", f.base, result.commit), "A\tnew name\nD\told");
  assert.equal(f.remote("show", result.commit + ":new name"), "before");
  assert.deepEqual(f.local(), f.original);
  assert.equal(f.git("diff", "--cached", "--name-only"), "");
});

test("reports the checked out branch when post-checkout fails after switching", (t) => {
  const f = initialize(t);
  f.hook("post-checkout", "echo checkout-stopped >&2; exit 1");
  const failure = f.cli(1, "start", branch);
  assert.equal(failure.stage, "worktree");
  assert.match(failure.detail, /checkout-stopped/);
  assert.equal(f.git("-C", failure.worktree, "branch", "--show-current"), branch);
  assert.equal(f.git("rev-parse", branch), f.base);
  assert.equal(failure.branch, branch);
  assert.equal(readFileSync(join(failure.worktree, "src/[id].ts"), "utf8"), "before\n");
  f.untouched();
});

for (const count of [0, 1, 2]) {
  test(`commit and draft preserve the reviewed body with ${count} trailing newlines`, (t) => {
    const f = setup(t);
    const reviewed = body + "\n".repeat(count);
    const args = f.prepare("[id].ts");
    writeFileSync(f.file, reviewed);
    args[6] = digest(reviewed);
    const result = f.cli(0, ...args);
    const raw = execFileSync("git", ["cat-file", "commit", result.commit], { cwd: f.env.BARE, env: f.env });
    assert.deepEqual(raw.subarray(raw.indexOf("\n\n") + 2), Buffer.from(title + "\n\n" + reviewed + "\n"));
    assert.equal(f.pulls()[0].body, reviewed);
  });
}

test("publishes Japanese text as UTF-8 even with a legacy commit encoding", (t) => {
  const f = setup(t);
  f.git("config", "i18n.commitEncoding", "ISO-8859-1");
  const args = f.prepare("[id].ts");
  const subject = "[Chore] dead を 1 件修正";
  const reviewed = "未使用の処理を削除。\nテストに合格。";
  args[4] = subject;
  args[6] = digest(reviewed);
  writeFileSync(f.file, reviewed);
  const result = f.cli(0, ...args);
  assert.equal(f.remote("show", "-s", "--encoding=UTF-8", "--format=%B", result.commit), subject + "\n\n" + reviewed);
  assert.equal(f.pulls()[0].title, subject);
  assert.equal(f.pulls()[0].body, reviewed);
  assert.equal(f.git("config", "i18n.commitEncoding"), "ISO-8859-1");
});

test("stops when a post-commit hook changes the encoding header without changing the message", (t) => {
  const f = setup(t);
  f.hook("post-commit", `changed=$(git cat-file commit HEAD | sed '1,/^$/d' | git -c i18n.commitEncoding=ISO-8859-1 commit-tree HEAD^{tree} -p HEAD^)
git update-ref HEAD "$changed" HEAD`);
  const args = f.prepare("[id].ts");
  const failure = f.cli(1, ...args);
  assert.equal(failure.stage, "commit");
  assert.match(f.git("cat-file", "commit", "HEAD"), /^encoding ISO-8859-1$/m);
  assert.equal(f.git("show", "-s", "--format=%P %T", "HEAD"), f.base + " " + args[3]);
  assert.equal(f.git("show", "-s", "--format=%B", "HEAD"), title + "\n\n" + body);
  f.untouched();
});

for (const hook of ["commit-msg", "post-commit"]) {
  test("rejects an invalid message byte substituted for U+FFFD by " + hook, (t) => {
    const f = setup(t);
    const args = f.prepare("[id].ts");
    const reviewed = "Passed \ufffd";
    args[6] = digest(reviewed);
    writeFileSync(f.file, reviewed);
    const altered = `printf '[Chore] dead 1\\n\\nPassed \\377\\n'`;
    if (hook === "commit-msg") {
      f.git("config", "i18n.commitEncoding", "ISO-8859-1");
      f.hook(hook, `${altered} > "$1"`);
    } else {
      f.hook(hook, `changed=$({ git cat-file commit HEAD | sed '/^$/q'; ${altered}; } | git hash-object -t commit -w --stdin)
git update-ref HEAD "$changed" HEAD`);
    }
    const failure = f.cli(1, ...args);
    assert.equal(failure.stage, "commit");
    assert.equal(failure.commit, f.git("rev-parse", "HEAD"));
    assert.equal(f.git("show", "-s", "--format=%P %T", "HEAD"), f.base + " " + args[3]);
    f.untouched();
  });
}

test("stops at commit when post-commit changes only the parent of the reviewed commit", (t) => {
  const f = setup(t);
  f.hook("post-commit", `extra=$(git cat-file commit HEAD | sed '1,/^$/d' | git commit-tree HEAD^{tree} -p HEAD)
git update-ref HEAD "$extra" HEAD`);
  const args = f.prepare("[id].ts");
  const failure = f.cli(1, ...args);
  assert.equal(failure.stage, "commit");
  assert.equal(failure.commit, f.git("rev-parse", "HEAD"));
  assert.equal(f.git("rev-parse", "HEAD^^"), f.base);
  assert.equal(f.git("rev-parse", "HEAD^{tree}"), args[3]);
  assert.equal(f.git("show", "-s", "--format=%B", "HEAD"), title + "\n\n" + body);
  assert.match(failure.detail, /Expected only parent/);
  f.untouched();
});

for (const [name, hook] of [
  ["pre-commit", "echo stopped >&2; exit 1"],
  ["pre-commit", "echo unexpected > extra; git add extra"],
  ["commit-msg", 'echo changed >> "$1"'],
]) {
  test("stops before push on " + hook, (t) => {
    const f = setup(t);
    f.hook(name, hook);
    const failure = f.cli(1, ...f.prepare("[id].ts"));
    assert.equal(failure.stage, "commit");
    if (hook.includes("exit")) assert.match(failure.detail, /stopped/);
    else assert.equal(failure.commit, f.git("rev-parse", "HEAD"));
    f.untouched();
  });
}

test("a failing hook exceeding the output limit reports the captured diagnostic and truncation", (t) => {
  const f = setup(t);
  f.hook("pre-commit", `echo "hook rejected changes" >&2
bun -e 'process.stderr.write("x".repeat(2000000))'
exit 1`);
  const failure = f.cli(1, ...f.prepare("[id].ts"));
  assert.equal(failure.stage, "commit");
  assert.match(failure.detail, /hook rejected changes/);
  assert.match(failure.detail, /truncated/i);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(failure.commit, undefined);
  f.untouched();
});

test("post-commit output exceeding the buffer reports the commit left on the branch", (t) => {
  const f = setup(t);
  f.hook("post-commit", `echo "post-commit diagnostic" >&2
bun -e 'process.stderr.write("x".repeat(2000000))'`);
  const failure = f.cli(1, ...f.prepare("[id].ts"));
  assert.equal(failure.stage, "commit");
  assert.match(failure.detail, /post-commit diagnostic/);
  assert.match(failure.detail, /truncated/i);
  const head = f.git("rev-parse", "HEAD");
  assert.notEqual(head, f.base);
  assert.equal(f.git("rev-parse", "refs/heads/" + branch), head);
  assert.equal(failure.commit, head);
  f.untouched();
});

test("a hook cannot redirect the reviewed push to another repository", (t) => {
  const f = setup(t);
  f.hook("post-commit", "git remote set-url --push origin git@github.com:team/other.git");
  const failure = f.cli(1, ...f.prepare("[id].ts"));
  assert.equal(failure.stage, "push");
  f.untouched();
});

test("stops before PR creation when the exact remote branch points at a different SHA", (t) => {
  const f = setup(t);
  const ref = "refs/heads/" + branch;
  writeFileSync(join(f.env.BARE!, "hooks/post-receive"), `#!/bin/sh
git update-ref ${ref} ${f.base}
`, { mode: 0o755 });
  const failure = f.cli(1, ...f.prepare("[id].ts"));
  assert.equal(failure.stage, "push");
  assert.equal(failure.branch, branch);
  assert.equal(f.remote("rev-parse", ref), f.base);
  assert.equal(failure.commit, f.git("rev-parse", "HEAD"));
  assert.notEqual(failure.commit, f.base);
  assert.deepEqual(f.pulls(), []);
});

test("stops before PR creation when the remote lookup fails after receiving the branch", (t) => {
  const f = setup(t);
  f.env.MODE = "lookup-failed";
  const failure = f.cli(1, ...f.prepare("[id].ts"));
  assert.equal(failure.stage, "push");
  assert.equal(failure.branch, branch);
  assert.equal(failure.commit, f.git("rev-parse", "HEAD"));
  assert.equal(f.remote("rev-parse", branch), failure.commit);
  assert.deepEqual(f.pulls(), []);
});

for (const rev of ["HEAD", "HEAD^"]) {
  test("refuses concurrent remote creation at " + rev, (t) => {
    const f = setup(t);
    f.hook("post-commit", `git push "$BARE" ${rev}:refs/heads/${branch}`);
    const failure = f.cli(1, ...f.prepare("[id].ts"));
    assert.equal(failure.stage, "push");
    assert.equal(f.remote("rev-parse", branch), f.git("rev-parse", rev));
    assert.deepEqual(f.pulls(), []);
  });
}

test("stops when the open PR lookup returns an object instead of a list", (t) => {
  const f = setup(t);
  f.env.MODE = "unknown-list";
  const failure = f.cli(1, ...f.prepare("[id].ts"));
  assert.equal(failure.stage, "pr");
  assert.equal(failure.commit, f.git("rev-parse", "HEAD"));
  assert.equal(f.remote("rev-parse", branch), failure.commit);
  assert.deepEqual(f.pulls(), []);
});

test("rejects a PR URL for another repository even when readback would match", (t) => {
  const f = setup(t);
  f.env.MODE = "wrong-url-repo";
  const failure = f.cli(1, ...f.prepare("[id].ts"));
  assert.equal(failure.stage, "pr");
  assert.equal(failure.url, "https://github.com/another/project/pull/1");
  assert.equal(failure.commit, f.remote("rev-parse", branch));
  const pulls = f.pulls();
  assert.equal(pulls.length, 1);
  assert.equal(pulls[0].html_url, failure.url);
  assert.equal(pulls[0].base.repo.full_name, "team/project");
});

for (const mode of ["existing", "disconnect", "head", "base", "fork", "draft", "body", "url", "base-repo", "branch", "closed", "title"]) {
  test("does not reuse, retry or report success for PR failure " + mode, (t) => {
    const f = setup(t);
    f.env.MODE = mode;
    const existing = { state: "open", head: { ref: branch }, body: privateText };
    if (mode === "existing") writeFileSync(f.store, JSON.stringify(existing) + "\n");
    const args = f.prepare("[id].ts");
    args[4] = "[cHoRe] dead 1";
    const failure = f.cli(1, ...args);
    assert.equal(failure.commit, f.remote("rev-parse", branch));
    assert.equal(f.pulls().length, 1);
    if (mode === "existing") assert.deepEqual(f.pulls(), [existing]);
    else if (mode !== "disconnect") {
      assert.equal(failure.stage, "verify");
      assert.equal(failure.url, "https://github.com/team/project/pull/1");
    }
  });
}
