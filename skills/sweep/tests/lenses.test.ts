/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "SKILL.md");

const sectionBody = (doc: string, heading: string) => {
  const start = doc.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `SKILL.md has ${heading}`);
  const rest = doc.slice(start + heading.length + 2);
  const next = rest.search(/^## /m);
  return next >= 0 ? rest.slice(0, next) : rest;
};

const codeSpans = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

test("the lens names listed in § 入力 match the first column of the § 観点 table, in order", () => {
  const doc = readFileSync(SKILL, "utf8");

  const marker = "観点の名前は";
  const inputSentence = sectionBody(doc, "## 入力")
    .split("\n")
    .find((line) => line.includes(marker));
  assert.ok(inputSentence, `§ 入力 has a sentence with ${marker}`);
  const listed = codeSpans(inputSentence.slice(inputSentence.indexOf(marker)));

  const tabled = sectionBody(doc, "## 観点")
    .split("\n")
    .map((line) => /^\| `([^`]+)` +\|/.exec(line)?.[1])
    .filter((name) => name !== undefined);

  assert.ok(listed.length > 0, "§ 入力 lists at least one lens");
  assert.ok(tabled.length > 0, "§ 観点 has at least one lens row");
  assert.deepEqual(listed, tabled);
});
