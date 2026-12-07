/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

const PROSE = "rules/conventions/PROSE.md";

const frontmatter = (doc: string) => {
  assert.ok(doc.startsWith("---\n"), "the file opens with frontmatter");
  const end = doc.indexOf("\n---\n", 4);
  assert.ok(end > 0, "the frontmatter closes");
  return doc.slice(0, end + "\n---\n".length);
};

test("PROSE.md carries the same paths: frontmatter as MARKDOWN.md", () => {
  const markdown = frontmatter(read("rules/conventions/MARKDOWN.md"));
  assert.match(markdown, /^paths:$/m);
  assert.equal(frontmatter(read(PROSE)), markdown);
});

test("the Issue, commit, PR, and PR-comment writing docs link to PROSE.md by a relative path", () => {
  for (const rel of [
    "skills/scoping/references/issue.md",
    "skills/_lib/publish.md",
    "skills/implement/references/publish.md",
  ]) {
    const targets = [...read(rel).matchAll(/\]\(([^)\s]*PROSE\.md)\)/g)].map((m) =>
      normalize(join(dirname(rel), m[1] ?? "")),
    );
    assert.ok(targets.length > 0, `${rel}: links to PROSE.md`);
    for (const target of targets) assert.equal(target, normalize(PROSE), `${rel}: the link resolves to ${PROSE}`);
  }
});

test("global/AGENTS.md does not tell agents to always read PROSE.md", () => {
  const row = read("global/AGENTS.md")
    .split("\n")
    .find((line) => line.startsWith("| `~/.claude/rules/conventions/PROSE.md` |"));
  assert.ok(row, "the guide lists PROSE.md");
  assert.doesNotMatch(row, /常に読む/);
});
