/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const GUIDE_PATH = join("global", "AGENTS.md");

const GUIDED_RULE = /`~\/\.claude\/rules\/([^`\s]+\.md)`/g;

function guidedRules(root: string): string[] {
  const text = readFileSync(join(root, GUIDE_PATH), "utf8");
  return [...text.matchAll(GUIDED_RULE)].map((match) => match[1] ?? "");
}

function ruleFiles(root: string): string[] {
  const dir = join(root, "rules");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .map((path) => path.split("\\").join("/"));
}

function guideViolations(root: string): string[] {
  const guided = guidedRules(root);
  const existing = new Set(ruleFiles(root));
  const guidedSet = new Set(guided);
  const missingFiles = guided
    .filter((rule) => !existing.has(rule))
    .map((rule) => `${GUIDE_PATH}: rules/${rule} does not exist`);
  const unguided = [...existing]
    .filter((rule) => !guidedSet.has(rule))
    .map((rule) => `${GUIDE_PATH}: rules/${rule} is not listed`);
  const duplicates = guided
    .filter((rule, index) => guided.indexOf(rule) !== index)
    .map((rule) => `${GUIDE_PATH}: rules/${rule} is listed more than once`);
  return [...missingFiles, ...unguided, ...duplicates].sort();
}

function withTempRepo(files: Record<string, string>, run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "global-rules-guide-"));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function guide(...rules: string[]): string {
  return ["| rule | 読むとき |", "| --- | --- |", ...rules.map((rule) => `| \`~/.claude/rules/${rule}\` | 常に読む |`)].join(
    "\n",
  );
}

test("global/AGENTS.md lists every .md under rules/ exactly once, and each listed rule exists", () => {
  assert.deepEqual(guideViolations(REPO_ROOT), []);
});

test("global/AGENTS.md lists the three core rules, and rules/PRINCIPLES.md does not exist", () => {
  const guided = guidedRules(REPO_ROOT);
  assert.ok(!existsSync(join(REPO_ROOT, "rules", "PRINCIPLES.md")), "rules/PRINCIPLES.md exists");
  for (const rule of [
    "core/BOUNDARIES.md",
    "core/OPERATION.md",
    "core/PREFLIGHT.md",
  ]) {
    assert.ok(guided.includes(rule), `${rule} is not listed`);
    assert.ok(existsSync(join(REPO_ROOT, "rules", rule)), `rules/${rule} does not exist`);
  }
});

test("guide check accepts a guide that lists every rule", () => {
  withTempRepo(
    {
      [GUIDE_PATH]: guide("A.md", "core/B.md"),
      "rules/A.md": "# A\n",
      "rules/core/B.md": "# B\n",
    },
    (root) => {
      assert.deepEqual(guideViolations(root), []);
    },
  );
});

test("guide check reports a rule under rules/ that the guide does not list", () => {
  withTempRepo(
    {
      [GUIDE_PATH]: guide("A.md"),
      "rules/A.md": "# A\n",
      "rules/core/B.md": "# B\n",
    },
    (root) => {
      assert.deepEqual(guideViolations(root), [`${GUIDE_PATH}: rules/core/B.md is not listed`]);
    },
  );
});

test("guide check reports a listed rule whose file does not exist under rules/", () => {
  withTempRepo(
    {
      [GUIDE_PATH]: guide("A.md", "core/missing.md"),
      "rules/A.md": "# A\n",
    },
    (root) => {
      assert.deepEqual(guideViolations(root), [`${GUIDE_PATH}: rules/core/missing.md does not exist`]);
    },
  );
});

test("guide check reports a rule listed more than once", () => {
  withTempRepo(
    {
      [GUIDE_PATH]: guide("A.md", "A.md"),
      "rules/A.md": "# A\n",
    },
    (root) => {
      assert.deepEqual(guideViolations(root), [`${GUIDE_PATH}: rules/A.md is listed more than once`]);
    },
  );
});
