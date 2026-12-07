/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { type Match, runProof } from "../scripts/proof.ts";
import { recheckOf } from "../scripts/rechecks.ts";
import { scopeOf } from "../scripts/scope.ts";
import { type Finding, treat, type Treated } from "../scripts/treatments.ts";
import { git, removeCreatedRootsAfterAll } from "./_launch-fixture.ts";

removeCreatedRootsAfterAll();

const callRule = (callee: string, language = "TypeScript"): string => `id: ${callee}\nlanguage: ${language}\nrule:\n  pattern: ${callee}($$$A)\n`;

const BASE_FILES: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "fixture", packageManager: "bun@1.4.5" })}\n`,
  "one.ts": "export function f(n: number) {\n  const a = 1;\n  one(n);\n  return a;\n}\n",
  "other.ts": "one(9);\n",
  "nested.ts": "export function f() {\n  two(1);\n  const g = () => {\n    return 1;\n  };\n  return g;\n}\n",
  "deleted.ts": "export function f() {\n  three(1);\n  const x = 1;\n  return 0;\n}\n",
  "top.ts": "four(1);\nconst x = 1;\n",
  "ü/é.ts": "export function f(n: number) {\n  const a = 1;\n  five(n);\n  return a;\n}\n",
  "note.py": 'print(\n  "x",\n)\nprint(\n  "y",\n)\nprint(\n  "z",\n)\n',
  "nine.ts": "export function f() {\n  const a = 1;\n  six(0);\n  return a;\n}\nexport function g() {\n  six(0);\n}\n",
  "ten.ts": "export function f() {\n  const a = 1;\n  seven(0);\n  return a;\n}\n",
  "only.ts": "eight(1);\n",
};

const CHANGED_FILES: Record<string, string> = {
  "one.ts": BASE_FILES["one.ts"].replace("const a = 1", "const a = 2"),
  "nested.ts": BASE_FILES["nested.ts"].replace("return 1;", "return 2;"),
  "deleted.ts": BASE_FILES["deleted.ts"].replace("  const x = 1;\n", ""),
  "top.ts": "four(1);\n",
  "ü/é.ts": BASE_FILES["ü/é.ts"].replace("const a = 1", "const a = 2"),
  "note.py": 'print(\n  "y",\n)\nprint(\n  "x",\n)\nprint(\n  "z",\n)\n',
  "nine.ts": BASE_FILES["nine.ts"].replace("const a = 1", "const a = 2"),
  "ten.ts": BASE_FILES["ten.ts"].replace("const a = 1", "const a = 2"),
  "only.ts": "eight(1);\nconst later = 0;\n",
};

const REPAIRED_FILES: Record<string, string> = {
  "one.ts": CHANGED_FILES["one.ts"].replace("  one(n);\n", ""),
  "nine.ts": CHANGED_FILES["nine.ts"].replace("  six(0);\n  return a;", "  return a;"),
  "ten.ts": CHANGED_FILES["ten.ts"].replace("seven(0)", "seven(1)"),
};

const root = mkdtempSync(join(tmpdir(), "launch-scope-"));
after(() => rmSync(root, { recursive: true, force: true }));

const commitAll = (repo: string, files: Record<string, string>, message: string): string => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
};

const repo = join(root, "repo");
mkdirSync(repo);
git(repo, "init", "-q");
const base = commitAll(repo, BASE_FILES, "base");
const changed = commitAll(repo, CHANGED_FILES, "change");
const repaired = commitAll(repo, REPAIRED_FILES, "repair");

const findingOf = (rule: string): Finding => ({
  quote: "",
  proof: { kind: "ast-grep", path: "", content: "", rule },
  location: "",
  condition: "c",
  problem: "p",
  action: "a",
});

let scopeCalls = 0;
const scope = () => {
  scopeCalls += 1;
  return scopeOf(repo, base, changed);
};

const treatedBy = (rule: string): Promise<Treated> => treat(repo, changed, base, "", findingOf(rule), scope);

const placesOf = (matches: Match[] | undefined): string[] | undefined => matches?.map(({ file, line, end_line }) => `${file}:${line}-${end_line}`);

test("a base match on another line of the function whose line the change edited is in-scope, and the same match in an unchanged file is out of scope", async () => {
  const treated = await treatedBy(callRule("one"));
  assert.equal(treated.treatment, "in-scope");
  assert.deepEqual(treated.in_scope, [{ file: "one.ts", text: "one(n)", line: 3, end_line: 3 }]);
  assert.deepEqual(treated.out_of_scope, [{ file: "other.ts", text: "one(9)", line: 1, end_line: 1 }]);
});

test("in_scope and out_of_scope split the matches of the current tree without overlap", async () => {
  const treated = await treatedBy(callRule("one"));
  const split = [...(treated.in_scope ?? []), ...(treated.out_of_scope ?? [])];
  assert.deepEqual(new Set(placesOf(split)), new Set(placesOf(treated.current?.verdict === "fails" ? treated.current.matches : [])));
  assert.equal(split.length, new Set(placesOf(split)).size);
});

test("a change inside an inner arrow leaves a match of the outer function outside that arrow out of scope", async () => {
  const treated = await treatedBy(callRule("two"));
  assert.equal(treated.treatment, "preexisting");
  assert.equal("in_scope" in treated, false);
  assert.equal("out_of_scope" in treated, false);
});

test("a hunk that only deletes lines inside a function puts the matches of that function in scope", async () => {
  const treated = await treatedBy(callRule("three"));
  assert.equal(treated.treatment, "in-scope");
  assert.deepEqual(placesOf(treated.in_scope), ["deleted.ts:2-2"]);
});

test("a hunk that only deletes a top-level line has no function and puts no match in scope", async () => {
  assert.equal((await treatedBy(callRule("four"))).treatment, "preexisting");
});

test("a file whose name has characters outside ASCII is scoped as one.ts is", async () => {
  const treated = await treatedBy(callRule("five"));
  assert.equal(treated.treatment, "in-scope");
  assert.deepEqual(treated.in_scope, [{ file: "ü/é.ts", text: "five(n)", line: 3, end_line: 3 }]);
});

test("in a file of another language only matches whose lines overlap a changed line are in scope, also when the match starts above the changed line", async () => {
  const treated = await treatedBy(callRule("print", "Python"));
  assert.equal(treated.treatment, "in-scope");
  assert.deepEqual(placesOf(treated.in_scope), ["note.py:1-3", "note.py:4-6"]);
  assert.deepEqual(placesOf(treated.out_of_scope), ["note.py:7-9"]);
});

test("a base match on a top-level line next to, but not on, a changed line is preexisting", async () => {
  assert.equal((await treatedBy(callRule("eight"))).treatment, "preexisting");
});

test("a test proof that fails on both trees is preexisting, because it has no place where it failed", async () => {
  const content = 'import { expect, test } from "bun:test";\ntest("one is two", () => expect(1).toBe(2));\n';
  const treated = await treat(repo, changed, base, "", { ...findingOf(""), proof: { kind: "test", path: "one.test.ts", content, rule: "" } }, scope);
  assert.deepEqual([treated.treatment, treated.current?.verdict, treated.base?.verdict], ["preexisting", "fails", "fails"]);
});

test("an ast-grep proof matching what the change added is proven and does not ask for the scope", async () => {
  const before = scopeCalls;
  const treated = await treatedBy("id: added\nlanguage: TypeScript\nrule:\n  pattern: const later = 0\n");
  assert.equal(treated.treatment, "proven");
  assert.equal("in_scope" in treated, false);
  assert.equal(scopeCalls, before);
});

const recheckAfterRepair = async (rule: string, tree: string) => {
  const treated = await treatedBy(rule);
  assert.equal(treated.treatment, "in-scope");
  const entry = { key: "1-self-1", proof: findingOf(rule).proof, basis: "in-scope", ...treated };
  return recheckOf(JSON.parse(JSON.stringify(entry)), await runProof(repo, tree, { kind: "ast-grep", rule }));
};

test("a repair that removes the in-scope match and leaves the out-of-scope match is fixed", async () => {
  const recheck = await recheckAfterRepair(callRule("one"), repaired);
  assert.deepEqual([recheck.state, recheck.current.verdict], ["fixed", "fails"]);
});

test("an in-scope finding whose in-scope match remains is open, and the reason names the file, line, and text of the match", async () => {
  const recheck = await recheckAfterRepair(callRule("one"), changed);
  assert.equal(recheck.state, "open");
  assert.ok(recheck.reason.includes('one.ts:3: "one(n)"'), recheck.reason);
  assert.ok(recheck.reason.includes("1 match "), recheck.reason);
  assert.ok(!recheck.reason.includes("other.ts"), recheck.reason);
});

test("a repair that removes the match of the changed function is fixed while a match of the same text remains in an unchanged function of the same file", async () => {
  assert.equal((await recheckAfterRepair(callRule("six"), repaired)).state, "fixed");
});

test("a repair that rewrites the text of the in-scope match into another match of the same rule is open", async () => {
  const recheck = await recheckAfterRepair(callRule("seven"), repaired);
  assert.equal(recheck.state, "open");
  assert.ok(recheck.reason.includes('ten.ts:3: "seven(1)"'), recheck.reason);
});
