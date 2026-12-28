import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const dir = join(import.meta.dirname, "..");
const skill = readFileSync(join(dir, "SKILL.md"), "utf8");

const cli = join(dir, "scripts", "launch.ts");
const help = spawnSync(process.execPath, [cli], { encoding: "utf8" });

test("the skill delegates changes and publication to the launcher", () => {
  assert.ok(skill.includes("`scripts/launch.ts`"));
  assert.match(skill, /outside (?:the )?sandbox/i);
  assert.match(skill, /only a publication request authorizes/i);
  assert.doesNotMatch(
    skill,
    /`jq |git [^`]*\b(?:add|commit|push)\b|gh pr (create|comment|edit|checks|ready)/,
  );
});

test("the documented launcher flags are supported by the public CLI", () => {
  assert.equal(help.status, 2);
  const usage = help.stderr;
  assert.deepEqual(
    Array.from(usage.matchAll(/launch\.ts (\w+)/g), (m) => m[1]),
    ["start", "resume"],
  );
  assert.ok(skill.includes("`launch.ts start <issue>`"));
  assert.match(usage, /launch\.ts start .*--no-publish/);
  const supported = new Set(usage.match(/--[a-z][a-z-]*/g));
  for (const flag of skill.match(/--[a-z][a-z-]*/g) ?? [])
    assert.ok(supported.has(flag), flag);
  assert.ok(skill.includes("`--no-publish`"));
});

test("the skill names the launch fields used for inspection, decisions and reporting", () => {
  for (const field of [
    "next.action",
    "next.condition",
    "next.args",
    "inspect.local",
    "inspect.publication",
    "summary.report",
    "summary.decision_args",
    "next.pull",
  ])
    assert.ok(skill.includes("`" + field + "`"), field);
});

test("only start and resume are public, even with valid former arguments", () => {
  for (const action of [
    "preflight",
    "prepare",
    "implement",
    "review",
    "repair",
    "reread",
    "continue",
    "capture",
    "run",
    "agree",
    "inspect",
    "body",
    "publishable",
    "publish",
    "published",
    "verify",
  ]) {
    const missing = join(dir, "nonexistent-worktree");
    const args =
      action === "preflight"
        ? ["--repo", missing]
        : action === "prepare"
          ? ["--repo", missing, "--issue", "42"]
          : ["--worktree", missing];
    if (action === "publish") args.push("--body-digest", "a".repeat(64));
    const result = spawnSync(process.execPath, [cli, action, ...args], {
      encoding: "utf8",
    });
    assert.equal(result.status, 2, action);
    assert.equal(result.stdout, "", action);
    assert.equal(result.stderr, help.stderr, action);
  }
});
