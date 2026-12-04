/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const DR_ROOT = "skills/dr";
const OPENER_CLAUSE = { from: "子の行は", to: "のどれかで始める" };
const PROS_AND_CONS_MARKER = "必須";
const NOT_VERIFIED_WORD = "`確かめていない。`";

function readLines(path: string): string[] {
  return readFileSync(join(REPO_ROOT, path), "utf8").split("\n");
}

function sectionLines(lines: string[], heading: string): string[] {
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, `heading not found: ${heading}`);
  const depth = heading.indexOf(" ");
  const end = lines.findIndex((line, i) => i > start && /^#+ /.test(line) && line.indexOf(" ") <= depth);
  return lines.slice(start + 1, end === -1 ? lines.length : end);
}

function linesAfter(section: string[], prefix: string): string[] {
  const next = section.flatMap((line, i) => (line.startsWith(prefix) ? [section[i + 1] ?? ""] : []));
  assert.ok(next.length > 0, `no line starts with ${prefix}`);
  return next;
}

function draftRow(root: string): string {
  const row = readLines(`${root}/SKILL.md`).find((line) => line.startsWith("| 4    | Draft     |"));
  assert.ok(row, `${root}: SKILL.md has a Draft row`);
  return row;
}

function childLineOpeners(row: string, clause: { from: string; to: string }): string[] {
  const start = row.indexOf(clause.from);
  assert.notEqual(start, -1, `Draft row lacks ${clause.from}`);
  const end = row.indexOf(clause.to, start);
  assert.notEqual(end, -1, `Draft row lacks ${clause.to} after ${clause.from}`);
  return [...row.slice(start, end + 1).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
}

function assertChildLine(next: string, openers: string[]): void {
  assert.ok(next.startsWith("  - {"), next);
  for (const opener of openers) {
    assert.ok(next.includes(opener), `${opener} missing from ${next}`);
  }
}

const template = readLines(`${DR_ROOT}/templates/madr-template.md`);
const openers = childLineOpeners(draftRow(DR_ROOT), OPENER_CLAUSE);

test(`${DR_ROOT} SKILL.md Draft row lists three child-line openers`, () => {
  assert.equal(openers.length, 3, openers.join(" / "));
});

test(`${DR_ROOT} template puts the verification child line right under each Decision Drivers bullet`, () => {
  for (const next of linesAfter(sectionLines(template, "## Decision Drivers"), "- ")) {
    assertChildLine(next, openers);
  }
});

test(`${DR_ROOT} template requires Pros and Cons for rejected options and puts the child line right under each Bad, because`, () => {
  const section = sectionLines(template, "## Pros and Cons of the Options");
  assert.ok(section.some((line) => line.startsWith("{") && line.includes(PROS_AND_CONS_MARKER)));
  for (const next of linesAfter(section, "- Bad, because")) {
    assertChildLine(next, openers);
  }
});

test(`${DR_ROOT} template puts no child line under the Consequences Bad, because`, () => {
  for (const next of linesAfter(sectionLines(template, "### Consequences"), "- Bad, because")) {
    assert.ok(!next.startsWith("  - "), next);
  }
});

test(`${DR_ROOT} SKILL.md Draft row names the not-verified opener, proposed status, and showing the line to the user`, () => {
  const row = draftRow(DR_ROOT);
  for (const word of [NOT_VERIFIED_WORD, "`proposed`", "利用者に示す"]) {
    assert.ok(row.includes(word), word);
  }
});
