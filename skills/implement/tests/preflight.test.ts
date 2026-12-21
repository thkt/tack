import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  launchRecord,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import { setup } from "./_verification.ts";

useLaunchFixture();

test("probe uses worker PATH, checks runtime and native features independently and hides output", () => {
  const cwd = mkdtempSync(join(tmpdir(), "worker-"));
  try {
    const probe = (...args: string[]) => {
      const result = spawnSync(
        process.execPath,
        [join(import.meta.dirname, "../scripts/preflight.ts"), ...args],
        {
          cwd,
          env: { PATH: cwd + ":/usr/bin:/bin" },
          encoding: "utf8",
        },
      );
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, result.status === 0 ? "" : args[0] + "\n");
      return result.status;
    };
    assert.equal(probe("executable", "git"), 0);
    assert.equal(probe("baseline", "missing-private-ref"), 1);
    assert.equal(probe("cache", cwd), 0);
    assert.deepEqual(readdirSync(cwd), []);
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
    assert.equal(probe("cache", binary), 1);
    assert.equal(probe("version", "1.5.0"), 0);
    assert.equal(probe("version", "1.5.0+abcd"), 0);
    assert.equal(probe("version", "1.5.0+dead"), 1);
    assert.equal(probe("bun-lint"), 1);
    assert.equal(probe("bun-check"), 0);
    assert.equal(probe("executable", "missing-private-tool"), 1);
    assert.equal(probe("baseline", "HEAD"), 1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const kind of ["bun-lint", "bun-check"]) {
  test(kind + " accepts colored help from the project runtime", () => {
    const probe = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../scripts/preflight.ts"), kind],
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

for (const [outside, condition, other] of [
  ["preflight:cache", "cache", "none"],
  ["preflight: cache", "cache", "none"],
  ["  preflight: bun-lint  \n", "bun-lint", "None"],
  ["preflight:baseline", "baseline", "N/A"],
  ["preflight:private-value", "feature", "未確認"],
  ["preflight:", "feature", "none"],
]) {
  test(
    "implementation resumes without repeating accepted verification after " +
      JSON.stringify(outside),
    () => {
      const result = JSON.stringify({
        outside,
        cannot_reach: other,
        better_approach: other,
      });
      const reply =
        condition === "baseline"
          ? { session_id: "s-1", structured_output: result, result: "blocked" }
          : { session_id: "s-1", result };
      const { start, resume, roles, worktree } = setup({
        implement: [{ reply }, IMPLEMENTED],
      });
      const stop = assertStopped(start(), "check-environment", "resume");
      assert.equal(stop.detail, "implementation: " + condition);
      assert.doesNotMatch(
        JSON.stringify([stop, launchRecord(worktree)]),
        /private-value/,
      );
      assertSucceeded(resume());
      assert.deepEqual(
        roles().filter((role) => role === "verify" || role === "compare"),
        ["verify", "compare"],
      );
    },
  );
}
