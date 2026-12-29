import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  readFileSync,
  mkdtempDisposableSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  commitToBase,
  fixture,
  git,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  run,
  launchRecord,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import { implementationBlock } from "../../scripts/launch/preflight.ts";
import { setup } from "../verification/fixtures/setup.ts";

useLaunchFixture();

test("worker survey reports local facts without exposing file contents or assuming readiness", () => {
  const f = fixture();
  const { repo } = f;
  commitToBase(f, {
    "src/AGENTS.md": "private instructions",
    ".tool-versions": "private runtime settings",
    "tests/item.test.ts": "private example",
    "tests/other.test.ts": "",
    "package.json": JSON.stringify({
      packageManager: "bun@0.0.1",
      scripts: { test: "private command", deploy: "private" },
    }),
  });
  const base = git(repo, "rev-parse", "HEAD");
  const survey = (path: string) => {
    const result = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../../scripts/launch/preflight.ts"),
        "survey",
        base,
      ],
      { cwd: repo, env: { PATH: path }, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /private|item\.test|other\.test|deploy/);
    return JSON.parse(result.stdout);
  };
  const path = dirname(process.execPath) + ":/usr/bin:/bin";
  const facts = survey(path);
  assert.equal(facts.head, base);
  assert.equal(facts.clean, true);
  assert.equal(facts.baseline, true);
  assert.equal(facts.pin, "0.0.1");
  assert.equal(facts.pinMatches, false);
  assert.equal(
    facts.revision,
    spawnSync(process.execPath, ["--revision"], {
      encoding: "utf8",
    }).stdout.trim(),
  );
  assert.equal(facts["bun-lint"], true);
  assert.equal(facts["bun-check"], true);
  assert.deepEqual(facts.scripts, ["test"]);
  git(repo, "switch", "--detach", "--quiet");
  assert.deepEqual(survey(path), facts);
  writeFileSync(join(repo, "private"), "dirty");
  assert.equal(survey(path).clean, false);
  const missing = survey("/usr/bin:/bin");
  assert.equal(missing.revision, null);
  assert.equal(missing.pinMatches, null);
  assert.equal(missing["bun-check"], false);
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ packageManager: "bun@" + facts.revision.split("+")[0] }),
  );
  assert.equal(survey(path).pinMatches, true);
  writeFileSync(join(repo, "package.json"), '{"private":');
  const broken = survey(path);
  assert.equal(broken.scripts, null);
  assert.equal(broken.head, base);
  assert.equal(broken.revision, facts.revision);
  unlinkSync(join(repo, "package.json"));
  symlinkSync("README.md", join(repo, "package.json"));
  assert.equal(survey(path).scripts, null);
  assert.deepEqual(survey(repo), { fallback: true });
});

test("probe uses worker PATH, checks runtime and native features independently and hides output", () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), "worker-"));
  const cwd = directory.path;
  const probe = (status: 0 | 1, ...args: string[]) => {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../../scripts/launch/preflight.ts"), ...args],
      {
        cwd,
        env: { PATH: cwd + ":/usr/bin:/bin" },
        encoding: "utf8",
      },
    );
    assert.equal(result.stderr, "");
    assert.equal(result.status, status);
    assert.equal(result.stdout, status === 0 ? "" : args[0] + "\n");
  };
  probe(0, "executable", "git");
  probe(1, "executable", "export");
  probe(1, "executable");
  writeFileSync(join(cwd, "local-tool"), "#!/bin/sh\n", { mode: 0o755 });
  probe(0, "executable", "local-tool");
  probe(1, "baseline", "missing-private-ref");
  probe(0, "cache", cwd);
  assert.deepEqual(readdirSync(cwd), ["local-tool"]);
  const binary = join(cwd, "bun");
  writeFileSync(
    binary,
    `#!/bin/sh
echo private >&2
case "$1" in
--revision) echo 1.5.0+abcd ;;
-e) echo "$0" ;;
check) echo 'Usage: bun check [flags]' ;;
lint) echo 'private'; exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  probe(1, "cache", binary);
  probe(0, "version", "1.5.0");
  probe(0, "version", "1.5.0+abcd");
  probe(1, "version", "1.5.0+dead");
  probe(1, "bun-lint");
  probe(0, "bun-check");
  probe(1, "executable", "missing-private-tool");
  probe(1, "baseline", "HEAD");
});

for (const kind of ["bun-lint", "bun-check"]) {
  test(kind + " accepts colored help from the project runtime", () => {
    const probe = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../../scripts/launch/preflight.ts"), kind],
      {
        env: {
          PATH: dirname(process.execPath) + ":/usr/bin:/bin",
          FORCE_COLOR: "1",
        },
        encoding: "utf8",
      },
    );
    assert.equal(probe.status, 0, probe.stdout + probe.stderr);
  });
}

test("implementation preflight accepts whitespace and redacts missing or unknown codes only after a leading marker", () => {
  assert.equal(implementationBlock("preflight: cache"), "cache");
  assert.equal(implementationBlock("preflight:"), "feature");
  assert.equal(implementationBlock("preflight:private-value"), "feature");
  for (const value of [
    "none",
    "see preflight:cache",
    "preflight",
    undefined,
    {},
  ])
    assert.equal(implementationBlock(value), null);
});

for (const [outside, condition, other] of [
  ["preflight:cache", "cache", "none"],
  ["  preflight: bun-lint  \n", "bun-lint", "None"],
  ["preflight:baseline", "baseline", "N/A"],
  ["preflight:private-value", "feature", "未確認"],
]) {
  test(
    "implementation resumes without repeating accepted verification after " +
      JSON.stringify(outside),
    () => {
      const result = JSON.stringify({
        outside,
        cannot_reach: other,
        better_approach: other,
        capture_required: false,
      });
      const reply =
        condition === "baseline"
          ? { session_id: "s-1", structured_output: result, result: "blocked" }
          : { session_id: "s-1", result };
      const { start, resume, roles, worktree, f } = setup({
        implement: [{ reply }, IMPLEMENTED],
      });
      const stop = assertStopped(start(), "check-environment", "resume");
      assert.equal(stop.detail, "implementation: " + condition);
      assert.doesNotMatch(
        JSON.stringify([stop, launchRecord(worktree)]),
        /private-value/,
      );
      const attempts = launchRecord(worktree).parallel_runs as {
        implementation: { condition: string };
      }[];
      assert.equal(attempts.at(-1)?.implementation.condition, condition);
      assertSucceeded(resume());
      assert.ok(
        readFileSync(join(f.logs, "implement-1-stdin"), "utf8").includes(
          "previously blocked " + condition + " prerequisite",
        ),
      );
      assert.deepEqual(
        roles().filter((role) => role === "verify"),
        ["verify"],
      );
    },
  );
}

test("a missing launcher runner blocks before either worker and can be retried", () => {
  const { start, roles, f, resume } = setup({}, true);
  const script = join(f.bin, "bun");
  const original = readFileSync(script, "utf8");
  writeFileSync(
    script,
    `#!/bin/sh
export PATH="${f.bin}:/usr/bin:/bin"
mv "${script}" "${script}.unavailable"
exec "${process.execPath}" "$@"
`,
  );
  const stop = assertStopped(start(), "check-environment", "resume");
  assert.match(String(stop.detail), /launcher: executable bun/);
  assert.deepEqual(roles(), []);
  writeFileSync(script, original, { mode: 0o755 });
  assertSucceeded(resume());
});

test("draft retries carry declared prerequisites and redact unknown diagnostics", () => {
  const blocked = (missing: string[]) => ({
    reply: {
      session_id: "v",
      result: JSON.stringify({
        preflight: missing.map((name) => ({
          check: "test:dom",
          missing: name,
        })),
      }),
    },
  });
  const { start, resume, f, roles } = setup(
    {
      verify: [
        blocked(["jsdom", "astro", "/secret/value", "secret.run"]),
        blocked(["astro"]),
      ],
    },
    false,
    ISSUE_REPLY.body,
    {
      "package.json": JSON.stringify({
        scripts: { "test:dom": "bun test" },
        devDependencies: { jsdom: "1", astro: "1" },
      }),
    },
  );
  const first = assertStopped(start(), "check-environment");
  assert.match(String(first.detail), /test:dom.*jsdom.*astro/);
  const second = assertStopped(resume(), "check-environment");
  assert.match(String(second.detail), /test:dom.*astro/);
  assert.doesNotMatch(String(second.detail), /jsdom/);
  const prompt = readFileSync(join(f.logs, "verify-1-stdin"), "utf8");
  assert.match(prompt, /test:dom.*jsdom.*astro/);
  assert.doesNotMatch(
    JSON.stringify([first, second, prompt]),
    /secret\.run|secret\/value/,
  );
  assert.equal(roles().filter((role) => role === "implement").length, 1);
});

test("a verification retry counts only new calls and rechecks the blocked role first", () => {
  const { start, resume, f, worktree } = setup({
    verify: [
      {
        reply: {
          session_id: "v",
          result: '{"preflight":"version"}',
          total_cost_usd: 0.25,
        },
      },
      {
        files: {
          "result.test.ts":
            'import {test,expect} from "bun:test"; test("ready",()=>expect(1).toBe(1));',
        },
        reply: {
          session_id: "next",
          result:
            '{"expected":"ready","conditions":[{"clause":"ready","method":"test"}],"findings":[]}',
          total_cost_usd: 0.125,
        },
      },
    ],
  });
  const first = assertStopped(start(), "check-environment");
  assert.equal(first.cost_usd, 0.75);
  const attempts = launchRecord(worktree).parallel_runs as {
    verification: { condition: string };
  }[];
  assert.equal(attempts.at(-1)?.verification.condition, "version");
  const second = assertSucceeded(resume());
  assert.equal(second.cost_usd, 2.125);
  const prompt = (name: string) =>
    readFileSync(join(f.logs, name + "-stdin"), "utf8");
  assert.match(prompt("verify-1"), /previously blocked version/);
  assert.doesNotMatch(prompt("implement-0"), /previously blocked/);
});

test("a required repository check runs after joining, without requiring CI for local work", () => {
  const body =
    ISSUE_REPLY.body +
    "\n## 検証\n- ローカル検査必須\n実装担当は公開前に bun run check:feedback を実行。公開後に CI を確認。";
  const { f, worktree } = setup({}, true, body);
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertSucceeded(run(f, (plan.next as { args: string[] }).args));
  const assignment = (name: string) => {
    const prompt = readFileSync(join(f.logs, name + "-0-stdin"), "utf8");
    assert.ok(prompt.includes("check:feedback"));
    assert.ok(prompt.includes("survey " + launchRecord(worktree).base));
    const line = prompt
      .split("\n")
      .find((line) => line.startsWith("CHECK_PLAN "));
    assert.ok(line, name);
    const plan = JSON.parse(line.slice(11));
    assert.equal(plan.repository.owner, "launcher");
    assert.equal(plan.repository.required, true);
    assert.equal(plan.repository.after, "integration");
    assert.equal(plan.ci, "not-requested");
    return plan.task;
  };
  assert.equal(assignment("implement"), "implementation-tests");
  assert.equal(assignment("verify"), "base-acceptance");

  const record = launchRecord(worktree);
  assert.equal(record.check_required, true);
  assert.ok(
    (record.checks as { isolated: boolean; exit_code: number }[]).some(
      (check) => check.isolated && check.exit_code === 0,
    ),
  );
});
