/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const README_PATH = "README.md";
const LIB = "skills/_lib";
const SKILL_HOMES = ["~/.claude/skills", "~/.agents/skills", "~/.gemini/config/skills"];

function unlinkedLibDocs(root: string): string[] {
  const text = readFileSync(join(root, README_PATH), "utf8");
  const docs = readdirSync(join(root, LIB))
    .filter((name) => name.endsWith(".md"))
    .sort();
  return SKILL_HOMES.flatMap((home) =>
    docs
      .filter((doc) => !text.includes(`ln -s <tack>/${LIB}/${doc} ${home}/_lib/${doc}\n`))
      .map((doc) => `${README_PATH}: ${LIB}/${doc} is not linked under ${home}/_lib`),
  );
}

function linkTargets(root: string, rel: string): string[] {
  return [...readFileSync(join(root, rel), "utf8").matchAll(/\]\(([^)\s#]+\.md)\)/g)].map((match) =>
    normalize(join(dirname(rel), match[1] ?? "")),
  );
}

function withTempRepo(files: Record<string, string>, run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "lib-docs-"));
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

test("README.md links every skills/_lib document under the skill directory of each agent", () => {
  assert.deepEqual(unlinkedLibDocs(REPO_ROOT), []);
});

test("README symlink check reports a skills/_lib document that one agent does not link", () => {
  withTempRepo(
    {
      [README_PATH]: [
        "```sh",
        "ln -s <tack>/skills/_lib/a.md ~/.claude/skills/_lib/a.md",
        "ln -s <tack>/skills/_lib/b.md ~/.claude/skills/_lib/b.md",
        "ln -s <tack>/skills/_lib/a.md ~/.agents/skills/_lib/a.md",
        "ln -s <tack>/skills/_lib/b.md ~/.agents/skills/_lib/b.md",
        "ln -s <tack>/skills/_lib/a.md ~/.gemini/config/skills/_lib/a.md",
        "```",
        "",
      ].join("\n"),
      "skills/_lib/a.md": "# a\n",
      "skills/_lib/b.md": "# b\n",
      "skills/_lib/run.ts": "",
    },
    (root) => {
      assert.deepEqual(unlinkedLibDocs(root), [
        `${README_PATH}: skills/_lib/b.md is not linked under ~/.gemini/config/skills/_lib`,
      ]);
    },
  );
});

test("the Issue, commit, PR, and PR-comment writing docs link to prose.md", () => {
  for (const rel of [
    "skills/scoping/references/issue.md",
    "skills/_lib/publish.md",
    "skills/implement/references/publish.md",
  ]) {
    const targets = linkTargets(REPO_ROOT, rel);
    assert.ok(targets.includes(normalize(join(LIB, "prose.md"))), `${rel}: links to ${LIB}/prose.md`);
  }
});
