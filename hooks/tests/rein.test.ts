import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { GIT_ENV, withTempRepo } from "../../skills/_lib/tests/_git-repo.ts";

const home = join(import.meta.dirname, "../..");
const cli = join(home, "bin/rein");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

function fixture(run: (repo: string, app: string, calls: () => string[]) => void) {
  withTempRepo(root => {
    const repo = realpathSync(root);
    const app = join(repo, "repos/app");
    mkdirSync(app, { recursive: true });
    git(app, "init", "-q");
    const log = join(repo, ".git/calls");
    for (const cwd of [repo, app]) {
      writeFileSync(join(cwd, ".rein.json"), "{}");
      writeFileSync(join(cwd, "package.json"), JSON.stringify({
        packageManager: "bun@1.5.0", scripts: { "check:feedback": `pwd >> "${log}" && test ! -f fail` },
      }));
      git(cwd, "add", "package.json", ".rein.json");
      git(cwd, "commit", "-qm", "base");
      writeFileSync(join(cwd, "change"), "changed");
      git(cwd, "add", "change");
    }
    writeFileSync(log, "");
    run(repo, app, () => readFileSync(log, "utf8").split("\n").filter(Boolean));
  });
}

function hook(cwd: string, command: string, event = "PreToolUse") {
  const input = JSON.stringify({ cwd, session_id: String(process.pid), tool_use_id: "call", hook_event_name: event, tool_input: { command } });
  return execFileSync(cli, ["--hook"], { cwd, input, encoding: "utf8" });
}

const direct = "git -C repos/app commit -m probe";

test("post uses the same starting directory when Claude changes cwd after an indirect commit", () => {
  fixture((repo, app, calls) => {
    const command = "cd repos/app && ./release.sh";
    assert.equal(hook(repo, command), "");
    assert.deepEqual(calls(), []);
    git(app, "commit", "-qm", "release");
    writeFileSync(join(app, "fail"), "");
    const result = JSON.parse(hook(app, command, "PostToolUse"));
    assert.equal(result.decision, "block");
    assert.ok(result.reason.includes(git(app, "rev-parse", "--short=7", "HEAD")));
    assert.deepEqual(calls(), [app]);
  });
});

test("only the child can deny a direct commit and ambiguous moves request a manual check", () => {
  fixture((repo, app, calls) => {
    writeFileSync(join(app, "fail"), "");
    assert.equal(JSON.parse(hook(repo, direct)).hookSpecificOutput.permissionDecision, "deny");
    assert.match(hook(repo, "git -C $target commit"), /手動/);
    assert.deepEqual(calls(), [app]);
  });
});

for (const mode of ["unchanged", "changed", "disabled"]) {
  test("pre and post checks for " + mode, () => {
    fixture((repo, app, calls) => {
      if (mode === "disabled") writeFileSync(join(app, ".rein.json"), '{"commitHook":false}');
      assert.equal(hook(repo, direct), "");
      assert.deepEqual(calls(), mode === "disabled" ? [] : [app]);
      git(app, "commit", "-qm", "probe");
      if (mode === "changed") writeFileSync(join(app, "change"), "different");
      assert.equal(hook(repo, direct, "PostToolUse"), "");
      assert.deepEqual(calls(), mode === "disabled" ? [] : mode === "changed" ? [app, app] : [app]);
    });
  });
}

test("the launch worktree gets its final check once, outside the agent shell's worktree", () => {
  fixture((repo, app, calls) => {
    writeFileSync(join(app, "bun.lock"), "");
    const command = "bun /path/to/launch.ts resume worktree";
    assert.equal(hook(repo, command), "");
    const source = `
      import { checkTurn } from "./skills/implement/scripts/check.ts";
      import { commitAll } from "./skills/implement/scripts/launch-state.ts";
      import { git } from "./skills/_lib/gate_record.ts";
      const app = process.argv[1];
      const check = await checkTurn(app, app, {});
      if (check?.outcome !== "passed") throw Error(JSON.stringify(check));
      const problem = commitAll(app, git(["rev-parse", "HEAD"], app), "joined", check.tree);
      if (problem) throw Error(JSON.stringify(problem));
    `;
    execFileSync(process.execPath, ["-e", source, app], { cwd: home, env: GIT_ENV });
    assert.equal(git(app, "log", "-1", "--format=%s"), "joined");
    assert.equal(hook(repo, command, "PostToolUse"), "");
    assert.deepEqual(calls(), [app]);
  });
});

test("the doctor identifies a shadow CLI, missing Bun and an incorrect gitlink", () => {
  withTempRepo(dir => {
    const run = (cwd: string, PATH: string, option = "--doctor") =>
      spawnSync(cli, [option], { cwd, encoding: "utf8", env: { ...process.env, PATH } });
    writeFileSync(join(dir, "rein"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const result = run(home, dir + ":" + process.env.PATH);
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes(git(home, "rev-parse", ":rein")));
    assert.ok(result.stdout.includes(join(home, "rein/src/commit-hook.ts")));
    assert.match(result.stdout, /1\.5\.0\+9749a871a/);
    assert.match(result.stderr, /PATH の別の rein/);
    for (const option of ["--hook", "classification"]) {
      const missing = run(home, "/usr/bin:/bin", option);
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /Bun .*PATH/);
    }
    const fake = join(dir, "home");
    mkdirSync(fake);
    git(fake, "init", "-q");
    mkdirSync(join(fake, "bin"));
    const entry = join(fake, "bin/rein");
    copyFileSync(cli, entry);
    const attempt = () => spawnSync(entry, ["--hook"], { cwd: dir, encoding: "utf8" });
    assert.match(attempt().stderr, /git submodule update --init/);
    symlinkSync(join(home, "rein"), join(fake, "rein"));
    const wrong = "1".repeat(40);
    git(fake, "update-index", "--add", "--cacheinfo", "160000," + wrong + ",rein");
    assert.ok(run(fake, process.env.PATH!).stderr.includes(wrong));
    assert.ok(attempt().stderr.includes(wrong));
  });
});

for (const host of ["claude", "codex", "agy"]) {
  test(host + " project registration preserves existing settings and points both events at this clone", () => {
    withTempRepo(dir => {
      const settings = join(dir, "settings.json");
      const original = '{"enabledPlugins":{"setup-rein@rein":true}}';
      writeFileSync(settings, original);
      const result = spawnSync(process.execPath, [join(home, "hooks/rein.ts"), host], {
        env: { ...process.env, HOME: dir, CLAUDE_CONFIG_DIR: dir, CODEX_HOME: dir }, encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(settings, "utf8"), original);
      if (host === "claude") {
        assert.match(result.stderr, /重複候補/);
        assert.doesNotMatch(readFileSync(join(home, "global/settings.json"), "utf8"), /rein@rein/);
      }
      const config = JSON.parse(result.stdout);
      const hooks = host === "agy" ? config["tack-rein"] : config.hooks;
      const events = ["PreToolUse", "PostToolUse"];
      if (host === "claude") events.push("PostToolUseFailure");
      assert.deepEqual(Object.keys(hooks), events);
      for (const event of events) {
        const [group] = hooks[event];
        assert.equal(group.matcher, host === "agy" ? "run_command" : "Bash");
        assert.equal(group.hooks[0].command, `'${cli}' --hook || exit 2`);
      }
    });
  });
}

test("agy run_command uses the child check and returns a native denial", () => {
  fixture((repo, app, calls) => {
    writeFileSync(join(app, "fail"), "");
    const input = JSON.stringify({
      cwd: repo, conversationId: "agy", hookEventName: "PreToolUse", toolCall: { args: { CommandLine: direct } },
    });
    const result = JSON.parse(execFileSync(cli, ["--hook"], { cwd: repo, input, encoding: "utf8" }));
    assert.equal(result.decision, "deny");
    assert.deepEqual(calls(), [app]);
  });
});
