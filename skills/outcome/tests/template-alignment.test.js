import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const template = join(root, "skills", "outcome", "templates", "outcome.md");
const skill = join(root, "skills", "outcome", "SKILL.md");
const rule = join(root, "rules", "core", "OUTCOME.md");

const HEADINGS = [
  /^## Outcome state$/m,
  /^### Behavior$/m,
  /^### Indicators$/m,
  /^## Non-goals$/m,
  /^## Constraints$/m,
];

test("the template headings stay English", () => {
  assert.ok(existsSync(template), `${template} exists`);
  const doc = readFileSync(template, "utf8");
  for (const heading of HEADINGS) {
    assert.match(doc, heading, `the template carries ${heading}`);
  }
});

test("the Indicators categories match between the template and the rules", () => {
  const rules = readFileSync(rule, "utf8");
  assert.ok(rules.includes("Time/Error rate/Value"), "the rules list Time, Error rate, and Value");
  const doc = readFileSync(template, "utf8");
  assert.match(doc, /^\| Time {2,}\|/m, "the Time row");
  assert.match(doc, /^\| Error rate \|/m, "the Error rate row");
  assert.match(doc, /^\| Value {2,}\|/m, "the Value row");
});

test("the emptiness word is TBD across the template and SKILL.md", () => {
  assert.match(readFileSync(template, "utf8"), /TBD/, "the template instructs how to write TBD");
  assert.match(
    readFileSync(skill, "utf8"),
    /Behavior が空、または TBD のみ\s*\|/,
    "the branch table row routes TBD to generate",
  );
});

test("SKILL.md branches on validate-outcome.ts and runs it through the validation too", () => {
  const doc = readFileSync(skill, "utf8");
  assert.match(
    doc,
    /scripts\/validate-outcome\.ts \.claude\/OUTCOME\.md/,
    "the branch runs the script",
  );
  assert.match(doc, /^\| absent \|/m, "the state absent row");
  assert.match(doc, /^\| empty {2}\|/m, "the state empty row");
  assert.match(doc, /^\| ok {5}\|/m, "the state ok row");
  assert.doesNotMatch(doc.split("---")[1], /\$HOME|~\//, "no hardcoded home path");
  const validateSteps = doc.match(/validate-outcome\.ts/g) || [];
  assert.ok(
    validateSteps.length >= 3,
    `the script runs in all three places: branch, generate, update (actual ${validateSteps.length})`,
  );
});

test("the generate steps name Indicators and the script's placeholder_left", () => {
  const doc = readFileSync(skill, "utf8");
  const start = doc.search(/^## 生成$/m);
  assert.ok(start >= 0, "a generate section exists");
  const rest = doc.slice(start + 1);
  const generate = rest.slice(0, rest.search(/^## /m));
  assert.match(generate, /Indicators/, "the generate steps name Indicators");
  assert.match(generate, /placeholder_left/, "the generate steps name the script's placeholder_left");
});

test("the update flow can add what generate dropped, and reads the indicator warning", () => {
  const doc = readFileSync(skill, "utf8");
  const update = doc.slice(doc.search(/^## 更新$/m));
  assert.ok(update, "an update section exists");
  assert.match(update, /冒頭文/, "the update flow names the opening prose");
  assert.match(update, /Indicators/, "the update flow names Indicators");
  assert.match(update, /missing_indicator/, "a step reads the indicator warning");
});
