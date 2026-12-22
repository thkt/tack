import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  issueDraftOf,
  quoteValidIn,
  requirementsOf,
} from "../../_lib/issue.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const skill = readFileSync(
  join(root, "skills", "implement", "SKILL.md"),
  "utf8",
);

const scoping = readFileSync(join(root, "skills/scoping/SKILL.md"), "utf8");

const result = spawnSync(
  process.execPath,
  ["skills/scoping/scripts/verify-issue.ts", "--help"],
  { cwd: root, encoding: "utf8" },
);
assert.equal(result.status, 0, result.stderr);
const help = result.stdout;
const handoff = scoping
  .split("## Verification and handoff", 2)[1]
  .split("\n## ", 1)[0];

function includesAll(doc: string, phrases: string[]) {
  for (const phrase of phrases)
    assert.ok(doc.includes(phrase), `Missing: ${phrase}`);
}

test("scoping and implement share three options for verification gaps", () => {
  includesAll(skill, [
    "](../scoping/SKILL.md#verification-and-handoff)",
    "`/scoping`",
  ]);
  const options = handoff
    .matchAll(/^\|([^|]+)\|/gm)
    .map((match) => match[1].trim())
    .filter((cell) => !/^:?-+:?$/.test(cell))
    .drop(1)
    .toArray();
  assert.deepEqual(options, [
    "check か撮影に入れる",
    "担当を決めて引き継ぐ",
    "今回の範囲から外す",
  ]);
});

test("the handoff and completion report cover the outcome and counterexample", () => {
  includesAll(handoff, ["## 完了条件", "counterexample"]);
  includesAll(scoping, ["--handoff"]);
  includesAll(skill, ["利用者に起きた結果", "反例", "未確認"]);
});

test("the headings advertised by the CLI make draft requirements quotable", () => {
  const headings = help.match(/^## .+$/gm);
  assert.deepEqual(headings, ["## 範囲", "## 完了条件"]);
  const example = headings
    .map((heading, index) => heading + "\n- Requirement " + index)
    .join("\n");
  const { missing_sections, citable_lines } = requirementsOf(example);
  assert.deepEqual(missing_sections, []);
  assert.deepEqual(citable_lines, ["- Requirement 0", "- Requirement 1"]);
  for (const line of citable_lines)
    assert.ok(quoteValidIn(example, line.slice(2)), line);
  for (const heading of ["## 不変条件", "## 状態と遷移"]) {
    assert.ok(help.includes(heading));
    assert.ok(quoteValidIn(heading + "\n- Keep input", "Keep input"));
  }
  includesAll(scoping, ["--check", "--draft", "citable_lines"]);
});

test("scoping uses the reviewed search or Issue and confirmed target for publication", () => {
  for (const flag of scoping.match(/--[a-z][a-z-]*/g) ?? [])
    assert.ok(help.includes(flag), flag);
  includesAll(scoping, [
    "](scripts/verify-issue.ts)",
    "--help",
    "--view",
    "--search",
    "--save",
    "Publish only with approval",
    "no permission to post",
    "Never start implementation",
  ]);
  assert.doesNotMatch(scoping, /gh issue (create|edit)/);
});

test("new libraries require a human decision", () => {
  const global = readFileSync(join(root, "global/AGENTS.md"), "utf8");
  includesAll(global, ["外部ライブラリを足すかは人が決める"]);
});

test("each documented Issue title produces the expected branch type", () => {
  const prefixes = help.match(/\[\w+\]/g) ?? [];
  const untyped = issueDraftOf("Example", "Body");
  assert.ok("reason" in untyped);
  assert.equal(untyped.reason, "issue-untyped");
  assert.deepEqual(
    untyped.detail.match(/\[\w+\]/g)?.sort(),
    prefixes.toSorted(),
  );
  const types = prefixes
    .values()
    .map(
      (prefix) => [prefix, issueDraftOf(prefix + " Example", "Body")] as const,
    );
  assert.deepEqual(Object.fromEntries(types), {
    "[Bug]": { type: "fix" },
    "[Feature]": { type: "feat" },
    "[Docs]": { type: "docs" },
    "[Chore]": { type: "chore" },
  });
});

test("tracked files have no stale paths to retired guides, scripts or folders", () => {
  const removedNames = [
    ["scoping", "references"].join("/"),
    ["docs", "research"].join("/"),
    ["find", "prior", "research"].join("-"),
    ["session", "md"].join("."),
    ["DOCUMENTS", "md"].join("."),
    [".ja", ""].join("/"),
    ["hooks", "_lib"].join("/"),
    ["_lib", "publish.md"].join("/"),
  ];
  const run = spawnSync(
    "git",
    ["grep", "-n", "-F", ...removedNames.flatMap((name) => ["-e", name])],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(
    run.stdout,
    "",
    `files still refer to ${removedNames.join(", ")}`,
  );
  assert.equal(run.status, 1, `git grep failed: ${run.stderr}`);
});
