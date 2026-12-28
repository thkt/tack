import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { probe } from "../../../bin/update-rein.ts";
import { GIT_ENV, withTempRepo } from "./_git-repo.ts";

const home = join(import.meta.dirname, "../../..");
const script = join(home, "bin/update-rein.ts");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

test("the compatibility probe refuses an index pointing at a different CLI", () => {
  withTempRepo((repo) => {
    const other = "1".repeat(40);
    git(repo, "update-index", "--add", "--cacheinfo", `160000,${other},rein`);
    git(repo, "init", "-q", "rein");
    git(join(repo, "rein"), "commit", "--allow-empty", "-qm", "wrong");
    const checkout = git(join(repo, "rein"), "rev-parse", "HEAD");
    assert.throws(() => probe(repo, repo, other), {
      code: "ERR_ASSERTION",
      actual: checkout,
      expected: other,
    });
  });
});

test(
  "only compatible pins produce a single draft, leaving main and the caller unchanged",
  { timeout: 60000 },
  () => {
    withTempRepo((repo) =>
      withTempRepo((rein) =>
        withTempRepo((remote) => {
          const drafts = join(remote, "drafts");
          const executable = (path: string, body: string) =>
            writeFileSync(path, "#!/bin/sh\nset -eu\n" + body, { mode: 0o755 });
          mkdirSync(join(rein, "bin"));
          executable(
            join(rein, "bin/rein"),
            `
if [ "$1" = classification ]; then
  cat rein/result
elif [ "$1" = affected ]; then
  echo '選択理由: value.test.ts ← changed'
elif [ "$1" = mutation ]; then
  mkdir -p .rein-records/mutator/report
  echo '{"files":{"value.ts":{"mutants":[{"mutatorName":"boundary","replacement":">=","status":"Killed"}]}}}' > .rein-records/mutator/report/mutation.json
else
  exit 1
fi`,
          );
          const version = (name: string) => {
            writeFileSync(
              join(rein, "result"),
              JSON.stringify({
                all: [name, "b"],
                quality: [name],
                assurance: ["b"],
              }),
            );
            git(rein, "add", ".");
            git(rein, "commit", "-qm", name);
            return git(rein, "rev-parse", "HEAD");
          };
          const before = version("a");
          const incompatible = version("changed");
          const after = version("a");
          mkdirSync(join(repo, "bin"));
          for (const file of [
            "package.json",
            "bun.lock",
            "bunfig.toml",
            ".gitignore",
            "bin/rein",
          ]) {
            copyFileSync(join(home, file), join(repo, file));
          }
          writeFileSync(
            join(repo, ".gitmodules"),
            `[submodule "rein"]\n path = rein\n url = ${rein}\n`,
          );
          git(repo, "add", ".");
          git(
            repo,
            "update-index",
            "--add",
            "--cacheinfo",
            `160000,${before},rein`,
          );
          git(repo, "commit", "-qm", "base");
          git(repo, "push", "-q", remote, "HEAD:refs/heads/main-test");
          git(remote, "symbolic-ref", "HEAD", "refs/heads/unused");
          git(remote, "branch", "main", "main-test");
          executable(
            join(remote, "gh"),
            `
case "$2" in
  list) if test -f "$DRAFTS"; then echo '[{"url":"existing"}]'; else echo '[]'; fi ;;
  create) echo "$@" >> "$DRAFTS" ;;
  *) exit 1 ;;
esac`,
          );
          const run = (sha: string) =>
            spawnSync(process.execPath, [script, sha, "--draft"], {
              cwd: repo,
              encoding: "utf8",
              env: {
                ...GIT_ENV,
                PATH: remote + ":" + process.env.PATH,
                DRAFTS: drafts,
                GIT_ALLOW_PROTOCOL: "file",
                GIT_CONFIG_COUNT: "1",
                GIT_CONFIG_KEY_0: `url.${remote}.insteadOf`,
                GIT_CONFIG_VALUE_0: "https://github.com/thkt/tack.git",
              },
            });
          assert.equal(run(before).status, 0);
          const missing = "f".repeat(40);
          const unavailable = run(missing);
          assert.ok(unavailable.status && unavailable.status > 0);
          assert.ok(unavailable.stdout.startsWith(before));
          assert.ok(unavailable.stderr.includes(missing), unavailable.stderr);
          const failed = run(incompatible);
          assert.ok(failed.status && failed.status > 0);
          assert.match(failed.stderr, /changed/);
          assert.equal(existsSync(drafts), false);
          assert.equal(git(remote, "branch", "--list", "rein/*"), "");
          const created = run(after);
          assert.equal(created.status, 0, created.stderr);
          assert.match(run(after).stdout, /existing/);
          const calls = readFileSync(drafts, "utf8");
          assert.equal(calls.match(/pr create/g)?.length, 1);
          assert(
            calls.includes(
              `--draft --head rein/${before}-${after} --base main`,
            ),
          );
          const branch = `rein/${before}-${after}`;
          assert.equal(
            git(remote, "diff", "--name-only", "main", branch),
            "rein",
          );
          assert.equal(git(remote, "rev-parse", branch + ":rein"), after);
          assert.equal(git(remote, "rev-parse", "main:rein"), before);
          assert.equal(git(repo, "rev-parse", ":rein"), before);
        }),
      ),
    );
  },
);
