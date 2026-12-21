import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const dir = join(import.meta.dirname, "..");
const skill = readFileSync(join(dir, "SKILL.md"), "utf8");

test("the documented commands use launch.ts and its supported flags", () => {
  assert.ok(skill.includes("`scripts/launch.ts`"));
  assert.match(skill, /sandbox\s*の外/);
  const result = spawnSync(process.execPath, ["scripts/launch.ts"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  const actions = Array.from(
    skill.matchAll(/`launch\.ts ([a-z-]+) [^`]+`/g),
    (match) => match[1],
  );
  assert.deepEqual([...new Set(actions)].sort(), ["start"]);
  for (const action of actions)
    assert.ok(result.stderr.includes("launch.ts " + action + " "));
  for (const flag of skill.match(/--[a-z][a-z-]*/g) ?? []) {
    assert.ok(
      result.stderr
        .split("\n")
        .some(
          (line) =>
            /launch\.ts (start|resume) /.test(line) && line.includes(flag),
        ),
      flag,
    );
  }
});

test("the skill follows the returned arguments and keeps publication decisions explicit", () => {
  for (const term of [
    "next.args",
    "next.instruction",
    "local_report",
    "summary.report",
    "inspect.local",
    "inspect.publication",
    "--no-publish",
  ]) {
    assert.ok(skill.includes("`" + term + "`"), term);
  }
  assert.match(skill, /公開依頼.*draft.*ready/);
  assert.doesNotMatch(
    skill,
    /`jq |git [^`]*\b(?:add|commit|push)\b|gh pr (create|comment|edit|checks|ready)/,
  );
});

test("only start and resume are public, even with valid former arguments", () => {
  const cli = join(dir, "scripts", "launch.ts");
  const help = spawnSync(process.execPath, [cli], { encoding: "utf8" }).stderr;
  assert.deepEqual(
    Array.from(help.matchAll(/launch\.ts (\w+)/g), (match) => match[1]),
    ["start", "resume"],
  );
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
    "ready",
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
    assert.equal(result.stderr, help, action);
  }
});
