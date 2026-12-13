import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TYPE_BY_PREFIX } from "../scripts/launch.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const skill = readFileSync(join(root, "skills", "implement", "SKILL.md"), "utf8");

test("scoping names the three handlings of a step launch.ts cannot carry out, and the launch check sends back any other", () => {
  const sufficiency = readFileSync(join(root, "skills", "scoping", "references", "sufficiency.md"), "utf8");
  const heading = "### `launch.ts` が実行できない手順の扱い";
  assert.ok(sufficiency.includes(heading), "sufficiency.md lost the section");
  const section = sufficiency.slice(sufficiency.indexOf(heading), sufficiency.indexOf("## 質問と再評価"));
  const rows = section.split("\n").filter((line) => line.startsWith("| ") && !/^\| (扱い|-)/.test(line));
  assert.equal(rows.length, 3, "the handlings an Issue may agree on");
  assert.match(sufficiency, /`launch\.ts` の実行の中で走る検証は、`check`、撮影、公開するときの CI の 3 つだけ/);
  const phase1 = skill.slice(skill.indexOf("## Phase 1"), skill.indexOf("## Phase 2"));
  assert.ok(phase1.includes("§ `launch.ts` が実行できない手順の扱い"), "Phase 1 does not name the section");
  for (const row of rows) {
    const name = row.split("|")[1].trim();
    assert.ok(phase1.toLowerCase().includes(name.toLowerCase()), `Phase 1 does not name the handling "${name}"`);
  }
  const actors = /実行の中の誰かとは、(.+?) を指す/.exec(section)?.[1];
  assert.ok(actors, "the section no longer says who is inside the run");
  assert.ok(phase1.includes(`${actors} のどれかへ作業を割り当てている`), `Phase 1 does not return a cell that assigns work to ${actors}`);
  assert.match(section, /人に示す選択肢にも/);
});

test("scoping places the guidance for vague improvement goals before the evidence section and specifies what the proposal covers", () => {
  const text = readFileSync(join(root, "skills", "scoping", "references", "sufficiency.md"), "utf8");
  const sections = text.split(/\n(?=## )/);
  const index = sections.findIndex((section) => section.startsWith("## 改善の目標が曖昧なとき\n"));
  assert.ok(index >= 0, "missing guidance for vague improvement goals");
  assert.equal(sections[index + 1]?.split("\n")[0], "## 根拠と方針の整理");
  for (const phrase of ["目指す結果", "変えてはいけない振る舞い", "達成を判定する測定やテスト", "仮説として扱う"]) {
    assert.ok(sections[index].includes(phrase), `the guidance is missing "${phrase}"`);
  }
});

test("scoping confirms a bug's root cause in the code before agreeing on a fix", () => {
  const path = ["skills", "scoping", "references", "sufficiency.md"];
  const from = "## 根拠と方針の整理";
  const to = "## UI の要求がある場合";
  const marker = "合意の前に根本原因をコードで確かめる";
  const points = {
    trigger: /既存のコードが要求と違う結果を返すことを直す要求/,
    form: /どのファイルのどの行が、どの入力でなぜ違う結果を返すか/,
    place: /症状が出る場所と原因の場所が違うときは、原因の場所を書く/,
    unidentified: /根本原因を特定できないときは、修正を合意しない/,
    scope: /原因の調査をその Issue の範囲にする/,
    report: /調査の結果を PR の本文に書くことを、その Issue の範囲に書く/,
    done: /結果が根本原因を[^。]*として述べているかは、`check` が確かめないので完了条件に入れない/,
    handover: /「担当を決めて引き継ぐ」で、PR をレビューする人への引き継ぎとして書く/,
  };
  const text = readFileSync(join(root, ...path), "utf8");
  const start = text.indexOf(from);
  const end = text.indexOf("\n## ", start + from.length) + 1;
  assert.ok(start >= 0 && text.startsWith(to, end), `${path.join("/")} lost the section`);
  const section = text.slice(start, end);
  const item = section.split("\n").find((line) => /^\d+\. /.test(line) && line.includes(marker));
  assert.ok(item, `${path.join("/")} has no numbered item that confirms the root cause`);
  for (const [name, pattern] of Object.entries(points))
    assert.match(item, pattern, `${path.join("/")} lost the ${name} point of the root-cause item`);
});

test("global/AGENTS.md leaves adding an external library to a human, and scoping checks a new dependency before agreeing", () => {
  const sectionOf = (relative, from) => {
    const text = readFileSync(join(root, relative), "utf8");
    const start = text.indexOf(from);
    assert.ok(start >= 0, `${relative} lost ${from}`);
    const next = text.indexOf("\n## ", start + from.length);
    return text.slice(start, next < 0 ? undefined : next + 1);
  };
  const numbered = (section) => section.split("\n").filter((line) => /^\d+\. /.test(line));

  const libraryItems = sectionOf("global/AGENTS.md", "### コードの書き方")
    .split("\n")
    .filter((line) => line.startsWith("- ") && line.includes("足すかは人が決める") && line.includes("記憶から書かず"));
  assert.equal(libraryItems.length, 1, "§ コードの書き方 does not have exactly one item that leaves adding a library to a human");

  const policy = numbered(sectionOf("skills/scoping/references/sufficiency.md", "## 根拠と方針の整理"))
    .find((line) => line.includes("既存部品・標準 API・導入済みライブラリ"));
  assert.ok(policy, "sufficiency.md lost the item that compares existing parts");
  assert.ok(policy.includes("[dependencies.md](dependencies.md)"), "the existing-parts item does not link dependencies.md");

  const dependencies = readFileSync(join(root, "skills/scoping/references/dependencies.md"), "utf8");
  const checks = numbered(dependencies);
  const expected = [
    "記憶から書かない",
    "レジストリにその名前がある",
    "ライセンスが対象 repo で使える",
    "直近の release か commit の日付",
    "install スクリプトを走らせない形",
    "§ 前提に書く",
  ];
  assert.equal(checks.length, expected.length, "dependencies.md does not have 6 checks");
  expected.forEach((phrase, index) =>
    assert.ok(checks[index].includes(phrase), `check ${index + 1} of dependencies.md lost ${phrase}`));
  assert.ok(checks[4].includes("通信できないとき"), "check 5 of dependencies.md lost the offline fallback");
  const lead = dependencies.slice(0, dependencies.indexOf(checks[0]));
  for (const phrase of ["依存が main に入るまで、Issue を合意しない", "lockfile を持つ repo では lockfile も入れる", "入った commit を、Issue の § 前提に"])
    assert.ok(lead.includes(phrase), `dependencies.md lost ${phrase} before its checks`);
});

test("the Phase 2 guide traces the commit behind an existing behavior through git log -S or git blame, and names its verification rules", () => {
  const sweepTrigger = /既存のコードが要求と違う結果を返すことを直す要求で根本原因を確かめたとき/;
  const sections = ["## Cross-method 検証", "## 一次ソース検証", "## 0 件の解釈", "## Same-origin sweep"];
  const skillDir = join(root, "skills", "scoping");
  const doc = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  const phase2 = /^## Phase 2[^\n]*\n([\s\S]*?)(?=^## )/m.exec(doc)?.[1];
  assert.ok(phase2, "scoping lost Phase 2");
  assert.ok(phase2.includes("](references/verification.md)"), "Phase 2 does not link references/verification.md");
  const traceStep = phase2.split("\n").find((line) => /^\d+\. /.test(line) && line.includes("既にある振る舞いを変えるか消す要求"));
  assert.ok(traceStep, "no Phase 2 step handles a request that changes or removes an existing behavior");
  assert.match(traceStep, /`git log -S` か `git blame` で見つけ/, "the step does not trace the commit with git log -S or git blame");
  assert.match(traceStep, /その commit の PR と Issue を読む/, "the step does not read the PR and Issue of the commit");
  const sweepStep = phase2.split("\n").find((line) => /^\d+\. /.test(line) && line.includes("](references/verification.md) § Same-origin sweep"));
  assert.ok(sweepStep, "no Phase 2 step sends work to § Same-origin sweep");
  assert.match(sweepStep, sweepTrigger, "the Same-origin sweep step lost its root-cause trigger");
  const verification = readFileSync(join(skillDir, "references", "verification.md"), "utf8");
  for (const heading of sections)
    assert.match(verification, new RegExp(`^${heading}$`, "m"), `verification.md lost "${heading}"`);
});

test("scoping sends a design with state to an independent review before it asks the user, through a section of sufficiency.md", () => {
  const heading = "## 状態を持つ仕組みの要求";
  const skillDir = join(root, "skills", "scoping");
  const doc = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  const phase2 = /^## Phase 2[^\n]*\n([\s\S]*?)(?=^## )/m.exec(doc)?.[1];
  assert.ok(phase2, "scoping lost Phase 2");
  const steps = phase2.split("\n").filter((line) => /^\d+\. /.test(line));
  const review = steps.findIndex((line) => line.includes("独立評価"));
  const question = steps.findIndex((line) => line.includes("利用者に選択肢と影響を示して質問する"));
  assert.ok(review >= 0, "no Phase 2 step runs an independent review");
  assert.ok(question >= 0, "no Phase 2 step asks the user");
  assert.ok(review < question, "the independent review step comes after the step that asks the user");
  assert.ok(steps[review].includes("](references/sufficiency.md) § 状態を持つ仕組みの要求"), "the review step does not link the section");
  const sufficiency = readFileSync(join(skillDir, "references", "sufficiency.md"), "utf8");
  assert.match(sufficiency, new RegExp(`^${heading}$`, "m"), `sufficiency.md lost "${heading}"`);
  const start = sufficiency.indexOf(heading);
  const next = sufficiency.indexOf("\n## ", start + heading.length);
  const section = sufficiency.slice(start, next < 0 ? undefined : next);
  for (const phrase of ["不変条件", "この作業に関わっていない agent"])
    assert.ok(section.includes(phrase), `the section does not name "${phrase}"`);
});

test("scoping keeps its SKILL.md body and sufficiency.md within 100 lines", () => {
  const body = (doc) => {
    assert.ok(doc.startsWith("---\n"), "SKILL.md opens with frontmatter");
    return doc.slice(doc.indexOf("\n---\n", 4) + "\n---\n".length);
  };
  const skillDir = join(root, "skills", "scoping");
  for (const [rel, text] of [
    ["SKILL.md", body(readFileSync(join(skillDir, "SKILL.md"), "utf8"))],
    ["references/sufficiency.md", readFileSync(join(skillDir, "references", "sufficiency.md"), "utf8")],
  ]) {
    const lines = text.trimEnd().split("\n").length;
    assert.ok(lines <= 100, `skills/scoping/${rel} is ${lines} lines`);
  }
});

test("the type prefixes scoping puts on a title are the keys launch.ts maps to a branch type", () => {
  const path = ["skills", "scoping", "references", "issue.md"];
  const text = readFileSync(join(root, ...path), "utf8");
  const prefixes = [...text.matchAll(/^\| `\[(\w+)\]` +\|/gm)].map((m) => m[1].toLowerCase()).sort();
  const keys = Object.keys(TYPE_BY_PREFIX).sort();
  assert.ok(keys.length > 0);
  assert.deepEqual(prefixes, keys, path.join("/"));
});

test("scoping asks a seventh question on the need and names three kinds of evidence of need", () => {
  const need = "必要";
  const heading = "## 必要の根拠";
  const next = "## 対象 repo の方針が課す手順";
  const kinds = ["観測", "決定", "上位の要求"];
  const otherKinds = ["observed", "decision", "parent issue"];
  const count = "7 つの問い";
  const staleCount = "6 つの問い";
  const tableRows = (text, header) =>
    text.split("\n").filter((line) => line.startsWith("| ") && !header.test(line));
  const firstColumn = (row) => row.split("|")[1].trim().replaceAll("`", "");
  const skillDir = join(root, "skills", "scoping");
  const label = "skills/scoping";
  const sufficiency = readFileSync(join(skillDir, "references", "sufficiency.md"), "utf8");
  const doc = readFileSync(join(skillDir, "SKILL.md"), "utf8");

  const questions = tableRows(sufficiency.slice(0, sufficiency.indexOf("\n## ")), /^\| (観点|-)/);
  assert.equal(questions.length, 7, `${label}: the question table`);
  assert.equal(firstColumn(questions.at(-1)), need, `${label}: the last question`);

  assert.match(sufficiency, new RegExp(`^${heading}$`, "m"), `${label}: sufficiency.md lost "${heading}"`);
  const start = sufficiency.indexOf(heading);
  const end = sufficiency.indexOf("\n## ", start + heading.length) + 1;
  assert.ok(end > 0 && sufficiency.startsWith(next, end), `${label}: "${heading}" is not followed by "${next}"`);
  const section = sufficiency.slice(start, end);
  assert.deepEqual(tableRows(section, /^\| (種類|-)/).map(firstColumn), kinds, `${label}: the kinds of evidence`);
  for (const kind of otherKinds) assert.ok(section.includes(kind), `${label}: the section does not name "${kind}"`);

  for (const [name, text] of [["sufficiency.md", sufficiency], ["SKILL.md", doc]]) {
    assert.ok(text.includes(count), `${label}/${name} does not say "${count}"`);
    assert.ok(!text.includes(staleCount), `${label}/${name} still says "${staleCount}"`);
  }
});

test("no tracked file in the repo refers to the removed research folder, its search script, the session guide, the documents rule, the Japanese mirror folder, or the removed hooks library folder", () => {
  const removedNames = [["docs", "research"].join("/"), ["find", "prior", "research"].join("-"), ["session", "md"].join("."), ["DOCUMENTS", "md"].join("."), [".ja", ""].join("/"), ["hooks", "_lib"].join("/"), ["_lib", "publish.md"].join("/")];
  const run = spawnSync("git", ["grep", "-n", "-F", ...removedNames.flatMap((name) => ["-e", name])], { cwd: root, encoding: "utf8" });
  assert.equal(run.stdout, "", `files still refer to ${removedNames.join(", ")}`);
  assert.equal(run.status, 1, `git grep failed: ${run.stderr}`);
});

test("issue.md ends its publishing steps with a paragraph that only reports the Issue URL and the agreed scope", () => {
  const text = readFileSync(join(root, "skills", "scoping", "references", "issue.md"), "utf8");
  const steps = text.slice(0, text.indexOf("\n## "));
  const paragraphs = steps.trim().split(/\n\n+/);
  assert.equal(paragraphs.at(-1), "Issue URL と合意範囲を報告する。");
});
