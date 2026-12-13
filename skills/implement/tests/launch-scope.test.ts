/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { type Match, runProof } from "../scripts/proof.ts";
import { recheckOf } from "../scripts/rechecks.ts";
import { scopeOf } from "../scripts/scope.ts";
import { basisOf, type Finding, treat, type Treated } from "../scripts/treatments.ts";
import { CLEAN, commitFile, fakeClaude, fakeReviewer, fixture, git, lastReview, prepare, reviewOut, run, SESSION_REPLY, shaped, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";

useLaunchFixture();

const callRule = (callee: string, language = "TypeScript"): string => `id: ${callee}\nlanguage: ${language}\nrule:\n  pattern: ${callee}($$$A)\n`;

const BASE_FILES: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "fixture", packageManager: "bun@1.4.5" })}\n`,
  "cli.ts": 'console.error("usage: check"); process.exit(2);\n',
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
  "twelve.ts": "export function f() {\n  const a = 1;\n  nine(0);\n  return a;\n}\nexport function g() {\n  nine(0);\n}\n",
  "thirteen.ts": "export function f() {\n  const a = 1;\n  ten(0);\n  return a;\n}\nexport function g() {\n  ten(0);\n}\n",
};

const CHANGED_FILES: Record<string, string> = {
  "cli.ts": 'console.log("gh pr ready");\n',
  "one.ts": BASE_FILES["one.ts"].replace("const a = 1", "const a = 2"),
  "nested.ts": BASE_FILES["nested.ts"].replace("return 1;", "return 2;"),
  "deleted.ts": BASE_FILES["deleted.ts"].replace("  const x = 1;\n", ""),
  "top.ts": "four(1);\n",
  "ü/é.ts": BASE_FILES["ü/é.ts"].replace("const a = 1", "const a = 2"),
  "note.py": 'print(\n  "y",\n)\nprint(\n  "x",\n)\nprint(\n  "z",\n)\n',
  "nine.ts": BASE_FILES["nine.ts"].replace("const a = 1", "const a = 2"),
  "ten.ts": BASE_FILES["ten.ts"].replace("const a = 1", "const a = 2"),
  "only.ts": "eight(1);\nconst later = 0;\n",
  "twelve.ts": BASE_FILES["twelve.ts"].replace("const a = 1", "const a = 2"),
  "thirteen.ts": BASE_FILES["thirteen.ts"].replace("const a = 1", "const a = 2"),
};

const REPAIRED_FILES: Record<string, string> = {
  "one.ts": CHANGED_FILES["one.ts"].replace("  one(n);\n", ""),
  "nine.ts": CHANGED_FILES["nine.ts"].replace("  six(0);\n  return a;", "  return a;"),
  "ten.ts": CHANGED_FILES["ten.ts"].replace("seven(0)", "seven(1)"),
  "twelve.ts": CHANGED_FILES["twelve.ts"].replace("  nine(0);\n}", "}"),
  "thirteen.ts": CHANGED_FILES["thirteen.ts"].replace("  ten(0);\n  return a;", "  return a;").replace("export function g() {\n", "export function g() {\n  const b = 1;\n"),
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

test("scope keeps the literal paths Git quotes in diff headers", async () => {
  const paths = ['a"b.txt', "a\tb.txt", "a\\tb.txt", "a\x1bb.txt"];
  const dir = join(root, "quoted");
  mkdirSync(dir);
  git(dir, "init", "-q");
  const before = commitAll(dir, { "note.txt": "before" }, "base");
  const after = commitAll(dir, Object.fromEntries(paths.map(path => [path, "added\n"])), "change");
  const result = await scopeOf(dir, before, after);
  assert.ok("scope" in result);
  assert.deepEqual([...result.scope.keys()].sort(), paths.sort());
});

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

test("a required finding preserves mixed matches in order, including repeated matches on the same line", () => {
  const f = fixture();
  const original = "mixed(0); mixed(0);\nmixed(1); mixed(1);\nmixed(2);\nmixed(3);\n";
  const edited = original.replaceAll(/mixed\([13]\);$/gm, "$& extra();");
  commitFile(f.repo, "mixed.ts", original);
  git(f.repo, "push", "-q", "origin", "main");
  assert.equal(prepare(f).status, 0);
  fakeClaude(f, `printf '%s' '${edited}' > mixed.ts\n${SESSION_REPLY}`);
  assert.equal(run(f, { action: "implement", worktree: worktreeOf(f) }).status, 0);
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self-1", [{ ...findingOf(callRule("mixed")) }]) } });
  const result = reviewOut(f);
  assert.equal(result.verdict, "rejected");
  const [required] = result.required;
  assert.equal(required.basis, "in-scope");
  const match = (line: number) => ({ file: "mixed.ts", text: `mixed(${line - 1})`, line, end_line: line });
  assert.deepEqual(required.in_scope, [match(2), match(2), match(4)]);
  assert.deepEqual(required.out_of_scope, [match(1), match(1), match(3)]);
  assert.deepEqual(lastReview(f).required, [required]);
});

test("in_scope and out_of_scope split the matches of the current tree without overlap", async () => {
  const treated = await treatedBy(callRule("one"));
  const split = [...(treated.in_scope ?? []), ...(treated.out_of_scope ?? [])];
  assert.deepEqual(new Set(placesOf(split)), new Set(placesOf(treated.current?.verdict === "fails" ? treated.current.matches : [])));
  assert.equal(split.length, new Set(placesOf(split)).size);
});

test("a change inside an inner arrow leaves a match of the outer function outside that arrow out of scope", async () => {
  const treated = await treatedBy(callRule("two"));
  assert.equal(treated.treatment, "out-of-scope");
  assert.equal("in_scope" in treated, false);
  assert.equal("out_of_scope" in treated, false);
});

test("a hunk that only deletes lines inside a function puts the matches of that function in scope", async () => {
  const treated = await treatedBy(callRule("three"));
  assert.equal(treated.treatment, "in-scope");
  assert.deepEqual(placesOf(treated.in_scope), ["deleted.ts:2-2"]);
});

test("a hunk that only deletes a top-level line has no function and puts no match in scope", async () => {
  assert.equal((await treatedBy(callRule("four"))).treatment, "out-of-scope");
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

test("a base match on a top-level line next to, but not on, a changed line is out-of-scope", async () => {
  assert.equal((await treatedBy(callRule("eight"))).treatment, "out-of-scope");
});

test("different CLI failures on both trees preserve both observations without establishing a common cause", async () => {
  const content = 'import { expect, test } from "bun:test";\ntest("draft unknown", () => { const cli = Bun.spawnSync([process.execPath, "cli.ts", "ready"]); expect(cli.stderr.toString()).toBe(""); expect(cli.stdout.toString()).toBe(""); });\n';
  const treated = await treat(repo, changed, base, "", { ...findingOf(""), proof: { kind: "test", path: "one.test.ts", content, rule: "" } }, scope);
  assert.deepEqual([treated.treatment, treated.current?.verdict, treated.base?.verdict], ["fails-on-both", "fails", "fails"]);
  assert.match(treated.base?.output ?? "", /usage: check/);
  assert.match(treated.current?.output ?? "", /gh pr ready/);
  assert.equal(basisOf(treated.treatment), null);
});

test("an ast-grep proof matching what the change added is proven and does not ask for the scope", async () => {
  const before = scopeCalls;
  const treated = await treatedBy("id: added\nlanguage: TypeScript\nrule:\n  pattern: const later = 0\n");
  assert.equal(treated.treatment, "proven");
  assert.equal("in_scope" in treated, false);
  assert.equal(scopeCalls, before);
});

const SCOPE_FAILED = "git diff from a to b did not exit with 0: fatal: bad object\nsecond line";
const scopeFails = () => Promise.resolve({ failed: SCOPE_FAILED });

test("an ast-grep proof matching on both trees is scope-unrunnable, not out-of-scope, and keeps the reason, when the changed lines cannot be found", async () => {
  const treated = await treat(repo, changed, base, "", findingOf(callRule("one")), scopeFails);
  assert.equal(basisOf(treated.treatment), null);
  assert.deepEqual([treated.treatment, treated.scope_reason], ["scope-unrunnable", SCOPE_FAILED]);
  assert.equal("in_scope" in treated, false);
});

test("only a scope-unrunnable finding has a scope reason", async () => {
  for (const callee of ["one", "two"]) assert.equal("scope_reason" in (await treatedBy(callRule(callee))), false, callee);
  assert.equal("scope_reason" in (await treatedBy("id: added\nlanguage: TypeScript\nrule:\n  pattern: const later = 0\n")), false);
});

test("a finding with a valid quote stays quoted and a match the change added stays proven when the changed lines cannot be found", async () => {
  const quoted = await treat(repo, changed, base, "## 範囲\n\n- scope item\n", { ...findingOf(callRule("one")), quote: "scope item" }, scopeFails);
  const proven = await treat(repo, changed, base, "", findingOf("id: added\nlanguage: TypeScript\nrule:\n  pattern: const later = 0\n"), scopeFails);
  assert.deepEqual([quoted.treatment, proven.treatment], ["quoted", "proven"]);
  assert.equal("scope_reason" in quoted || "scope_reason" in proven, false);
});

const recheckAfterRepair = async (rule: string, tree: string, scopeBase = base) => {
  const treated = await treatedBy(rule);
  assert.equal(treated.treatment, "in-scope");
  const entry = { key: "1-self-1", proof: findingOf(rule).proof, basis: "in-scope", ...treated };
  return recheckOf(JSON.parse(JSON.stringify(entry)), await runProof(repo, tree, { kind: "ast-grep", rule }), () => scopeOf(repo, scopeBase, tree));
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

test("a repair that removes only the match in the unchanged function leaves the match of the changed function, so the finding stays open", async () => {
  const recheck = await recheckAfterRepair(callRule("nine"), repaired);
  assert.equal(recheck.state, "open");
  assert.ok(recheck.reason.includes('twelve.ts:3: "nine(0)"'), recheck.reason);
});

test("a repair that changes another function holding an out-of-scope match brings that match into scope, so the finding is open and its in_scope holds that match", async () => {
  const recheck = await recheckAfterRepair(callRule("ten"), repaired);
  assert.equal(recheck.state, "open");
  assert.deepEqual(recheck.in_scope, [{ file: "thirteen.ts", text: "ten(0)", line: 7, end_line: 7 }]);
  assert.deepEqual(recheck.out_of_scope, []);
});

test("the recheck of an in-scope finding splits the matches of the current tree by the scope found again, and holds the outside ones as out_of_scope", async () => {
  const recheck = await recheckAfterRepair(callRule("one"), repaired);
  assert.deepEqual([recheck.in_scope, recheck.out_of_scope], [[], [{ file: "other.ts", text: "one(9)", line: 1, end_line: 1 }]]);
});

test("the recheck of an in-scope finding is unrunnable, not fixed, when git diff cannot find the changed lines, and the reason names git diff", async () => {
  const recheck = await recheckAfterRepair(callRule("one"), repaired, "0123456789abcdef0123456789abcdef01234567");
  assert.equal(recheck.state, "unrunnable");
  assert.ok(recheck.reason.includes("could not find the changed lines") && recheck.reason.includes("git diff"), recheck.reason);
});

test("the recheck of an in-scope finding is unrunnable when ast-grep cannot scan the functions", async () => {
  const saved = process.env.LAUNCH_AST_GREP;
  const rule = callRule("one");
  const treated = await treatedBy(rule);
  const now = await runProof(repo, repaired, { kind: "ast-grep", rule });
  process.env.LAUNCH_AST_GREP = join(root, "no-such-ast-grep");
  try {
    const recheck = await recheckOf({ key: "k", proof: findingOf(rule).proof, basis: "in-scope", ...treated }, now, () => scopeOf(repo, base, repaired));
    assert.equal(recheck.state, "unrunnable");
    assert.ok(recheck.reason.includes("ast-grep scan of the functions"), recheck.reason);
  } finally {
    if (saved === undefined) delete process.env.LAUNCH_AST_GREP;
    else process.env.LAUNCH_AST_GREP = saved;
  }
});

test("the recheck of an in-scope finding whose proof now passes is fixed with an empty out_of_scope and does not find the scope", async () => {
  let asked = 0;
  const entry = { key: "k", proof: findingOf(callRule("one")).proof, basis: "in-scope", in_scope: [], out_of_scope: [] };
  const recheck = await recheckOf(entry, { verdict: "passes", output: "" }, () => {
    asked += 1;
    return scopeOf(repo, base, repaired);
  });
  assert.deepEqual([recheck.state, recheck.out_of_scope, asked], ["fixed", [], 0]);
});
