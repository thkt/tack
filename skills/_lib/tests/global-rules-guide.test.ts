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

const README_PATH = "README.md";

const RULE_SYMLINK = /^ln -s <tack>\/rules\/(\S+) ~\/\.claude\/rules\/(\S+)$/gm;

function readmeSymlinkViolations(root: string): string[] {
  const text = readFileSync(join(root, README_PATH), "utf8");
  const links = [...text.matchAll(RULE_SYMLINK)].map((match) => ({ source: match[1] ?? "", target: match[2] ?? "" }));
  const sources = links.map((link) => link.source);
  const existing = new Set(ruleFiles(root));
  const linked = new Set(sources);
  const mismatched = links
    .filter((link) => link.source !== link.target)
    .map((link) => `${README_PATH}: rules/${link.source} is linked to ~/.claude/rules/${link.target}`);
  const missingFiles = sources
    .filter((rule) => !existing.has(rule))
    .map((rule) => `${README_PATH}: rules/${rule} does not exist`);
  const unlinked = [...existing]
    .filter((rule) => !linked.has(rule))
    .map((rule) => `${README_PATH}: rules/${rule} is not linked`);
  const duplicates = sources
    .filter((rule, index) => sources.indexOf(rule) !== index)
    .map((rule) => `${README_PATH}: rules/${rule} is linked more than once`);
  return [...mismatched, ...missingFiles, ...unlinked, ...duplicates].sort();
}

function readme(...links: [string, string][]): string {
  return ["```sh", ...links.map(([source, target]) => `ln -s <tack>/rules/${source} ~/.claude/rules/${target}`), "```"].join("\n");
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

test("README.md links every .md under rules/ exactly once, to the same relative path under ~/.claude/rules/", () => {
  assert.deepEqual(readmeSymlinkViolations(REPO_ROOT), []);
});

test("README symlink check reports a rule under rules/ that the README does not link", () => {
  withTempRepo(
    {
      [README_PATH]: readme(["A.md", "A.md"]),
      "rules/A.md": "# A\n",
      "rules/core/B.md": "# B\n",
    },
    (root) => {
      assert.deepEqual(readmeSymlinkViolations(root), [`${README_PATH}: rules/core/B.md is not linked`]);
    },
  );
});
