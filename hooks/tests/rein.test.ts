import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { GIT_ENV, withTempRepo } from "../../skills/_lib/tests/_git-repo.ts";

const home = join(import.meta.dirname, "../..");
const cli = join(home, "bin/rein");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

function fixture(
  run: (repo: string, app: string, calls: () => string[]) => void,
) {
  withTempRepo((root) => {
    const repo = realpathSync(root);
    const app = join(repo, "repos/app");
    mkdirSync(app, { recursive: true });
    git(app, "init", "-q");
    const log = join(repo, ".git/calls");
    for (const cwd of [repo, app]) {
      writeFileSync(join(cwd, ".rein.json"), "{}");
      writeFileSync(
        join(cwd, "package.json"),
        JSON.stringify({
          packageManager: "bun@1.5.0",
          scripts: { "check:feedback": `pwd >> "${log}" && test ! -f fail` },
        }),
      );
      git(cwd, "add", "package.json", ".rein.json");
      git(cwd, "commit", "-qm", "base");
      writeFileSync(join(cwd, "change"), "changed");
      git(cwd, "add", "change");
    }
    writeFileSync(log, "");
    run(repo, app, () => readFileSync(log, "utf8").split("\n").filter(Boolean));
  });
}

function registered(host: string): string {
  const config = JSON.parse(
    execFileSync(process.execPath, [join(home, "hooks/rein.ts"), host], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );
  return (config.hooks ?? config["tack-rein"]).PreToolUse[0].hooks[0].command;
}

const handler = registered("claude");

function hook(cwd: string, command: string, event = "PreToolUse") {
  const input = JSON.stringify({
    cwd,
    session_id: String(process.pid),
    tool_use_id: "call",
    hook_event_name: event,
    tool_input: { command },
  });
  return execFileSync("/bin/sh", ["-c", handler], {
    cwd,
    input,
    encoding: "utf8",
  });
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
    assert.ok(
      result.reason.includes(git(app, "rev-parse", "--short=7", "HEAD")),
    );
    assert.deepEqual(calls(), [app]);
  });
});

test("only the child can deny a direct commit and ambiguous moves request a manual check", () => {
  fixture((repo, app, calls) => {
    writeFileSync(join(app, "fail"), "");
    assert.equal(
      JSON.parse(hook(repo, direct)).hookSpecificOutput.permissionDecision,
      "deny",
    );
    assert.match(hook(repo, "git -C $target commit"), /手動/);
    assert.deepEqual(calls(), [app]);
  });
});

for (const mode of ["unchanged", "changed", "disabled"]) {
  test("pre and post checks for " + mode, () => {
    fixture((repo, app, calls) => {
      if (mode === "disabled")
        writeFileSync(join(app, ".rein.json"), '{"commitHook":false}');
      assert.equal(hook(repo, direct), "");
      assert.deepEqual(calls(), mode === "disabled" ? [] : [app]);
      git(app, "commit", "-qm", "probe");
      if (mode === "changed") writeFileSync(join(app, "change"), "different");
      assert.equal(hook(repo, direct, "PostToolUse"), "");
      assert.deepEqual(
        calls(),
        mode === "disabled" ? [] : mode === "changed" ? [app, app] : [app],
      );
    });
  });
}

test(
  "launch checks development and isolation once each without another agent check",
  { timeout: 20000 },
  () => {
    fixture((repo, app, calls) => {
      const file = join(app, "package.json");
      const pkg = JSON.parse(readFileSync(file, "utf8"));
      mkdirSync(join(app, "control"));
      writeFileSync(
        join(app, "control/package.json"),
        '{"name":"control","version":"1.0.0"}',
      );
      writeFileSync(
        file,
        JSON.stringify({ ...pkg, dependencies: { control: "file:./control" } }),
      );
      execFileSync(
        process.execPath,
        ["install", "--lockfile-only", "--ignore-scripts"],
        { cwd: app },
      );
      const command = "bun /path/to/launch.ts resume worktree";
      assert.equal(hook(repo, command), "");
      const source = `
      import { checkTurn } from "./skills/implement/scripts/check.ts";
      import { commitAll } from "./skills/implement/scripts/launch-state.ts";
      import { git } from "./skills/_lib/gate_record.ts";
      const app = process.argv[1];
      const check = await checkTurn(app, app, {});
      if (check?.outcome !== "passed" || !check.isolated || check.development.outcome !== "passed") throw Error(JSON.stringify(check));
      const problem = commitAll(app, git(["rev-parse", "HEAD"], app), "joined", check.tree);
      if (problem) throw Error(JSON.stringify(problem));
    `;
      execFileSync(process.execPath, ["-e", source, app], {
        cwd: home,
        env: GIT_ENV,
      });
      assert.equal(git(app, "log", "-1", "--format=%s"), "joined");
      const runs = calls();
      assert.equal(runs.length, 2);
      assert.equal(runs[0], app);
      assert.match(runs[1], /\/tack-verify-[^/]+\/repo$/);
      assert.equal(hook(repo, command, "PostToolUse"), "");
      assert.deepEqual(calls(), runs);
    });
  },
);

test("the doctor identifies a shadow CLI, missing Bun and an incorrect gitlink", () => {
  withTempRepo((dir) => {
    const run = (cwd: string, PATH: string, option = "--doctor") =>
      spawnSync(cli, [option], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH },
      });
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
    const attempt = () =>
      spawnSync(entry, ["--hook"], { cwd: dir, encoding: "utf8" });
    assert.match(attempt().stderr, /git submodule update --init/);
    symlinkSync(join(home, "rein"), join(fake, "rein"));
    const wrong = "1".repeat(40);
    git(
      fake,
      "update-index",
      "--add",
      "--cacheinfo",
      "160000," + wrong + ",rein",
    );
    assert.ok(run(fake, process.env.PATH!).stderr.includes(wrong));
    assert.ok(attempt().stderr.includes(wrong));
  });
});

for (const host of ["claude", "codex", "agy"]) {
  test(
    host +
      " project registration preserves existing settings and points both events at this clone",
    () => {
      withTempRepo((dir) => {
        const settings = join(dir, "settings.json");
        const original = '{"enabledPlugins":{"setup-rein@rein":true}}';
        writeFileSync(settings, original);
        const result = spawnSync(
          process.execPath,
          [join(home, "hooks/rein.ts"), host],
          {
            env: {
              ...process.env,
              HOME: dir,
              CLAUDE_CONFIG_DIR: dir,
              CODEX_HOME: dir,
            },
            encoding: "utf8",
          },
        );
        assert.equal(result.status, 0, result.stderr);
        assert.equal(readFileSync(settings, "utf8"), original);
        if (host === "claude") {
          assert.match(result.stderr, /重複候補/);
          const global = JSON.parse(
            readFileSync(join(home, "global/settings.json"), "utf8"),
          );
          assert.notEqual(global.enabledPlugins?.["setup-rein@rein"], true);
          assert.notEqual(global.enabledPlugins?.["rein@rein"], true);
          assert.equal(global.extraKnownMarketplaces?.rein, undefined);
          assert.deepEqual(JSON.parse(result.stdout).enabledPlugins, {
            "setup-rein@rein": false,
            "rein@rein": false,
          });
        }
        const config = JSON.parse(result.stdout);
        const hooks = host === "agy" ? config["tack-rein"] : config.hooks;
        const events = ["PreToolUse", "PostToolUse"];
        if (host === "claude") events.push("PostToolUseFailure");
        assert.deepEqual(Object.keys(hooks), events);
        for (const event of events) {
          const [group] = hooks[event];
          assert.equal(group.matcher, host === "agy" ? "run_command" : "Bash");
          assert.ok(group.hooks[0].command.includes(home));
          assert.ok(group.hooks[0].command.includes("--hook"));
        }
      });
    },
  );
}

test("agy run_command uses the child check and returns a native denial", () => {
  fixture((repo, app, calls) => {
    writeFileSync(join(app, "fail"), "");
    const input = JSON.stringify({
      cwd: repo,
      conversationId: "agy",
      hookEventName: "PreToolUse",
      toolCall: { args: { CommandLine: direct } },
    });
    const result = JSON.parse(
      execFileSync(cli, ["--hook"], { cwd: repo, input, encoding: "utf8" }),
    );
    assert.equal(result.decision, "deny");
    assert.deepEqual(calls(), [app]);
  });
});

test(
  "registration allows recovery but refuses commits when the checkout cannot check them",
  { timeout: 30000 },
  () => {
    withTempRepo((repo) => {
      const commandLine = registered("codex").replaceAll(home, repo);
      const run = (command: string, PATH = process.env.PATH) =>
        spawnSync("/bin/sh", ["-c", commandLine], {
          cwd: repo,
          env: { ...process.env, PATH },
          encoding: "utf8",
          input: JSON.stringify({
            cwd: repo,
            hook_event_name: "PreToolUse",
            tool_input: { command },
          }),
        });
      const check = (PATH = process.env.PATH) => {
        for (const command of [
          "ls",
          "git -C rein status",
          "git submodule update --init -- rein",
        ]) {
          const result = run(command, PATH);
          assert.equal(result.status, 0, result.stderr);
          assert.doesNotMatch(result.stdout, /"deny"/);
        }
        for (const command of [direct, "ls && git commit -m probe"]) {
          const result = run(command, PATH);
          assert.equal(result.status, 2, result.stderr);
        }
      };
      mkdirSync(join(repo, "bin"));
      const entry = join(repo, "bin/rein");
      writeFileSync(entry, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      check();
      const input = JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: { args: { CommandLine: direct } },
      });
      const agy = execFileSync(
        "/bin/sh",
        ["-c", registered("agy").replaceAll(home, repo)],
        { input, encoding: "utf8" },
      );
      assert.equal(JSON.parse(agy).decision, "deny");
      copyFileSync(cli, entry);
      symlinkSync(join(home, "hooks"), join(repo, "hooks"));
      check();
      const rein = join(repo, "rein");
      git(
        repo,
        "init",
        "-q",
        "--separate-git-dir",
        join(repo, ".git/module"),
        "rein",
      );
      mkdirSync(join(rein, "bin"));
      mkdirSync(join(rein, "src"));
      writeFileSync(join(rein, "bin/rein"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      writeFileSync(join(rein, "src/index.ts"), "");
      writeFileSync(
        join(rein, "src/commit-hook.ts"),
        `
      const input = await Bun.stdin.text();
      require("node:fs").appendFileSync("events", input + "\\n");
      process.stdout.write(JSON.stringify({ systemMessage: input }));
    `,
      );
      git(rein, "add", ".");
      git(rein, "commit", "-qm", "base");
      git(
        repo,
        "update-index",
        "--add",
        "--cacheinfo",
        "160000," + "1".repeat(40) + ",rein",
      );
      check();
      git(
        repo,
        "update-index",
        "--add",
        "--cacheinfo",
        "160000," + git(rein, "rev-parse", "HEAD") + ",rein",
      );
      for (const hook_event_name of ["PreToolUse", "PostToolUse"]) {
        const input =
          JSON.stringify({
            cwd: repo,
            hook_event_name,
            session_id: "session",
            tool_use_id: "tool",
            tool_input: { command: "cd repos/app; ./release.sh" },
            extra: "preserved",
          }) + "\n";
        const output = execFileSync("/bin/sh", ["-c", commandLine], {
          cwd: home,
          input,
          encoding: "utf8",
        });
        assert.equal(output, JSON.stringify({ systemMessage: input }));
        assert.equal(readFileSync(join(repo, "events"), "utf8"), input + "\n");
        writeFileSync(join(repo, "events"), "");
      }
      writeFileSync(join(repo, "bin/bun"), "#!/bin/sh\necho old\n", {
        mode: 0o755,
      });
      check(join(repo, "bin") + ":" + process.env.PATH);
      writeFileSync(join(rein, "untracked"), "");
      check();
    });
  },
);

for (const [command, target, event] of [
  ["cd repos/app; ./release.sh", "app", "PostToolUse"],
  ["cd repos/app\n./release.sh", "app", "PostToolUseFailure"],
  ['cd "$app" && ./release.sh', "app", "PostToolUse"],
  ["cd repos/app >/dev/null && ./release.sh", "app", "PostToolUse"],
  ["./release.sh; cd repos/app", "home", "PostToolUse"],
  ["./release.sh; cd repos/app; ./release.sh", "both", "PostToolUse"],
]) {
  test(
    "reports commits across a cwd change: " + command,
    { timeout: 20000 },
    () => {
      fixture((repo, app, calls) => {
        assert.equal(hook(repo, direct), "");
        git(app, "commit", "-qm", "probe");
        assert.equal(hook(repo, direct, "PostToolUse"), "");
        hook(repo, command);
        const roots =
          target === "both" ? [repo, app] : [target === "home" ? repo : app];
        for (const root of roots) {
          writeFileSync(join(root, "fail"), "");
          git(root, "add", "fail");
          git(root, "commit", "-qm", "release");
        }
        const result = JSON.parse(hook(app, command, event));
        assert.equal(result.decision, "block");
        for (const root of roots) {
          assert.ok(result.reason.includes(root));
          assert.ok(
            result.reason.includes(git(root, "rev-parse", "--short=7", "HEAD")),
          );
        }
        assert.deepEqual(calls().sort(), [app, ...roots].sort());
      });
    },
  );
}

test("a cwd change within a worktree consumes the same commit only once", () => {
  fixture((repo, app, calls) => {
    const command = "cd repos; ./release.sh";
    hook(repo, command);
    git(repo, "commit", "-qm", "release");
    hook(join(repo, "repos"), command, "PostToolUse");
    assert.deepEqual(calls(), [repo]);
    const move = "cd repos/app && git commit -m probe";
    hook(repo, move);
    git(app, "commit", "-qm", "probe");
    assert.equal(hook(app, move, "PostToolUse"), "");
    assert.deepEqual(calls(), [repo, app]);
  });
});

test("missing and relative cwd cannot fall back to Home", () => {
  for (const cwd of [undefined, "repos/app"]) {
    const input = JSON.stringify({
      cwd,
      hook_event_name: "PreToolUse",
      tool_input: { command: "ls" },
    });
    const result = spawnSync(cli, ["--hook"], { input, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /cwd.*check:feedback/);
  }
});

test("the same Bun shim must resolve to the pinned revision in the target", () => {
  withTempRepo((dir) => {
    const target = realpathSync(dir);
    writeFileSync(join(dir, "package.json"), '{"packageManager":"bun@1.5.0"}');
    writeFileSync(
      join(dir, "bun"),
      `#!/bin/sh
if [ "$PWD" = "$TARGET" ] && [ "$1" = --revision ]; then echo "$REV"; exit 0; fi
exec "${process.execPath}" "$@"
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(dir, ".rein.json"),
      '{"runner":"bun","testGlobs":["*.test.ts"]}',
    );
    writeFileSync(join(dir, "value.test.ts"), "");
    const run = (REV: string) =>
      spawnSync(cli, ["--repo", target, "classification", "--json"], {
        cwd: home,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: dir + ":" + process.env.PATH,
          TARGET: target,
          REV,
        },
      });
    const wrong = run("1.4.5");
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /Bun .*1\.4\.5/);
    const pinned = run("1.5.0+9749a871a");
    assert.equal(pinned.status, 0, pinned.stderr);
  });
});

for (const [command, both] of [
  ["cd repos/app; ./release.sh", false],
  ["cd repos/app\n./release.sh", false],
  ["./release.sh; cd repos/app; ./release.sh", true],
] as const) {
  test(
    "a first visit without a reflog baseline requests a manual check: " +
      command,
    { timeout: 20000 },
    () => {
      fixture((repo, app, calls) => {
        hook(repo, command);
        for (const root of both ? [repo, app] : [app]) {
          writeFileSync(join(root, "fail"), "");
          git(root, "add", "fail");
          git(root, "commit", "-qm", "release");
        }
        const result = JSON.parse(hook(app, command, "PostToolUse"));
        assert.equal(result.decision, both ? "block" : undefined);
        const notice = result.systemMessage;
        assert.ok(notice.includes(app));
        assert.match(notice, /check:feedback.*手動/);
        if (both)
          assert.ok(
            result.reason.includes(git(repo, "rev-parse", "--short=7", "HEAD")),
          );
        assert.deepEqual(calls(), both ? [repo] : []);
        hook(repo, command);
        assert.equal(hook(app, command, "PostToolUse"), "");
        assert.deepEqual(calls(), both ? [repo] : []);
      });
    },
  );
}

test("registered post hook advises manual checks on an old branch or missing cwd", () => {
  withTempRepo((repo) => {
    for (const [command, cwd] of [
      [handler.replaceAll(home, repo), repo],
      [handler, undefined],
    ] as const) {
      const input = JSON.stringify({
        cwd,
        hook_event_name: "PostToolUse",
        tool_input: { command: direct },
      });
      const output = execFileSync("/bin/sh", ["-c", command], {
        cwd: repo,
        input,
        encoding: "utf8",
      });
      assert.match(JSON.parse(output).systemMessage, /check:feedback.*手動/);
    }
  });
});

test("registration without a host explains where to merge the output", () => {
  const result = spawnSync(process.execPath, [join(home, "hooks/rein.ts")], {
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  for (const file of [
    ".claude/settings.local.json",
    ".codex/hooks.json",
    ".agents/hooks.json",
  ])
    assert.ok(result.stderr.includes(file), file);
});

function withFeedback(
  run: (context: {
    repo: string;
    module: string;
    log: string;
    input: string;
    check: (phase: string, id?: string, fail?: boolean) => number;
    commit: (name: string, fail?: boolean) => number;
  }) => void,
) {
  withTempRepo((repo) => {
    const module = join(repo, "rein");
    mkdirSync(module);
    git(module, "init", "-q");
    git(module, "commit", "--allow-empty", "-qm", "pin");
    const log = join(repo, ".git/checks");
    const input = join(repo, "input");
    const script = join(home, "bin/feedback.ts");
    const check = (phase: string, id = "a", fail = false) => {
      const result = spawnSync(process.execPath, [script], {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...GIT_ENV,
          REIN_FULL: undefined,
          REIN_BASE: undefined,
          TACK_FEEDBACK_CALL: phase + id.repeat(64),
          FAIL: fail ? "1" : "0",
        },
      });
      assert.equal(result.status, fail ? 1 : 0, result.stderr);
      return readFileSync(log, "utf8").length;
    };
    writeFileSync(input, "base");
    git(repo, "add", "input");
    git(
      repo,
      "update-index",
      "--add",
      "--cacheinfo",
      "160000," + git(module, "rev-parse", "HEAD") + ",rein",
    );
    git(repo, "commit", "-qm", "base");
    const commit = (name: string, fail = false) => {
      writeFileSync(input, name);
      git(repo, "add", "input");
      const count = check("pre", "a", fail);
      git(repo, "commit", "-qm", name);
      return count;
    };
    writeFileSync(join(repo, ".rein.json"), "{}");
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({
        packageManager: "bun@1.5.0",
        scripts: {
          "check:feedback": `bun "${script}"`,
          "check:local": 'printf x >> .git/checks && test "$FAIL" != 1',
        },
      }),
    );
    git(repo, "add", ".rein.json", "package.json");
    run({ repo, module, log, input, check, commit });
  });
}

test("the registered hook runs feedback once across a commit with a gitlink", () => {
  withFeedback(({ repo, log }) => {
    const command = "git commit -m feedback";
    assert.equal(hook(repo, command), "");
    git(repo, "commit", "-qm", "feedback");
    assert.equal(hook(repo, command, "PostToolUse"), "");
    assert.equal(readFileSync(log, "utf8"), "x");
  });
});

test("only the original call can reuse successful feedback once", () => {
  withFeedback(({ commit, check }) => {
    const once = commit("same");
    assert.equal(check("post"), once);
    assert.equal(check("post"), once + 1);
    const other = commit("other");
    assert.equal(check("post", "b"), other + 1);
    const failed = commit("failure", true);
    assert.equal(check("post"), failed + 1);
  });
});

test("feedback is repeated for changed or untracked files", () => {
  withFeedback(({ repo, input, commit, check }) => {
    const changed = commit("changed");
    writeFileSync(input, "altered");
    assert.equal(check("post"), changed + 1);
    const untracked = commit("untracked");
    const extra = join(repo, "extra");
    writeFileSync(extra, "new");
    assert.equal(check("post"), untracked + 1);
  });
});

test("feedback is repeated for a second commit or moved gitlink", () => {
  withFeedback(({ repo, module, commit, check }) => {
    const amended = commit("amended");
    git(repo, "commit", "--allow-empty", "-qm", "second");
    assert.equal(check("post"), amended + 1);
    const moved = commit("moved");
    git(module, "commit", "--allow-empty", "-qm", "moved");
    assert.equal(check("post"), moved + 1);
  });
});
