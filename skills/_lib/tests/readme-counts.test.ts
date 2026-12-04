/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function itemsAfter(lines: string[], index: number, unit: string): number {
  const rest = lines.slice(index + 1);
  if (unit === "行") {
    const open = rest.findIndex((line) => line.startsWith("```"));
    if (open === -1) return 0;
    const close = rest.findIndex((line, i) => i > open && line.startsWith("```"));
    return rest.slice(open + 1, close === -1 ? rest.length : close).filter((line) => line.trim() !== "").length;
  }
  const first = rest.findIndex((line) => line.startsWith("- "));
  if (first === -1) return 0;
  const end = rest.findIndex((line, i) => i > first && !line.startsWith("- "));
  return rest.slice(first, end === -1 ? rest.length : end).length;
}

function countMismatches(text: string): string[] {
  const lines = text.split("\n");
  return lines.flatMap((line, index) => {
    const match = /次の (\d+) (点|行)/.exec(line);
    if (match === null) return [];
    const stated = Number(match[1]);
    const actual = itemsAfter(lines, index, match[2] ?? "");
    return stated === actual ? [] : [`line ${index + 1}: states ${stated} ${match[2]}, lists ${actual}`];
  });
}

test("every 次の N 点 and 次の N 行 in README.md matches the number of bullets or commands that follow it", () => {
  assert.deepEqual(countMismatches(readFileSync(join(REPO_ROOT, "README.md"), "utf8")), []);
});

test("the count check reports a note list with more bullets than its lead-in states", () => {
  const text = "次の 2 点に注意する。\n\n- a\n- b\n- c\n\n## next\n";
  assert.deepEqual(countMismatches(text), ["line 1: states 2 点, lists 3"]);
});

test("the count check reports a command block with fewer lines than its lead-in states", () => {
  const text = "次の 3 行を実行する。\n\n```sh\nln -s a b\nln -s c d\n```\n";
  assert.deepEqual(countMismatches(text), ["line 1: states 3 行, lists 2"]);
});

test("the count check accepts lead-ins whose bullets and commands match", () => {
  const text = "次の 2 行を実行する。\n\n```sh\nln -s a b\nln -s c d\n```\n\n次の 1 点に注意する。\n\n- a\n";
  assert.deepEqual(countMismatches(text), []);
});
