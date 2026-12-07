/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SELF = relative(REPO_ROOT, fileURLToPath(import.meta.url));

const RETIRED_PATHS = ["skills/dr", "skills/outcome", "rules/core/OUTCOME.md", ".claude/OUTCOME.md"];

const RETIRED_MENTION =
  /\/dr(?![A-Za-z0-9])|\/outcome(?![A-Za-z0-9])|skills\/dr|skills\/outcome|OUTCOME\.md|MADR|決定記録/g;

const retiredMentions = (text: string): string[] => [...text.matchAll(RETIRED_MENTION)].map((m) => m[0]);

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, encoding: "utf8" })
    .split("\0")
    .filter((path) => path !== "" && path !== SELF && !path.startsWith("scripts/rein/"));
}

test("the dr and outcome skills, rules/core/OUTCOME.md and .claude/OUTCOME.md do not exist", () => {
  assert.deepEqual(
    RETIRED_PATHS.filter((path) => existsSync(join(REPO_ROOT, path))),
    [],
  );
});

test("no tracked file outside scripts/rein/ mentions the retired skills, OUTCOME.md, MADR or 決定記録", () => {
  const violations = trackedFiles().flatMap((path) =>
    retiredMentions(readFileSync(join(REPO_ROOT, path), "utf8")).map((hit) => `${path}: ${hit}`),
  );
  assert.deepEqual(violations, []);
});

test("the mention check reports every retired name in a text that contains them", () => {
  const text =
    "Run `/dr` or /outcome. See skills/dr/SKILL.md, skills/outcome, .claude/OUTCOME.md, the MADR template and 決定記録.";
  assert.deepEqual(retiredMentions(text), [
    "/dr",
    "/outcome",
    "skills/dr",
    "skills/outcome",
    "OUTCOME.md",
    "MADR",
    "決定記録",
  ]);
});

test("the mention check ignores /dr and /outcome followed by a letter or digit, and the bare words", () => {
  const text = "See /drafts, /outcomes, /dr2, the dr skill, an outcome, OUTCOME and 決定.";
  assert.deepEqual(retiredMentions(text), []);
});
