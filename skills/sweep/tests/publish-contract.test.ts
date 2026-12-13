/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("sweep names its publisher, branch, subject and separate public body", () => {
  const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  assert.ok(doc.includes("`scripts/publish.ts inspect`"));
  assert.ok(doc.includes("`scripts/publish.ts inspect BRANCH BASE`"));
  const before = doc.match(/^4\. [\s\S]*?(?=^5\. )/m)?.[0];
  assert.ok(before);
  assert.match(before, /最初の修正の前に元の repo で `scripts\/publish\.ts start BRANCH` を実行する/);
  assert.match(before, /返された repo が依頼先で、HEAD が origin の既定ブランチの先端（BASE）に一致することを確かめる/);
  assert.match(before, /不明・不一致なら直さずに止める/);
  assert.match(before, /候補がなければ worktree を作らない/);
  assert.match(before, /TARGET、BASE と start が返した branch を控え/);
  assert.match(before, /修正前の検査から公開まで専用 worktree だけで行う/);
  assert.match(before, /repo 相対パスで.*候補を確認し直す/);
  assert.match(before, /依存関係.*元の index、未 commit の変更、秘密はコピーしない/);
  assert.ok(before.includes("scripts/publish.ts check TARGET BASE -- COMMAND..."));
  assert.ok(before.includes("scripts/publish.ts check TARGET BASE FILE... -- COMMAND..."));
  assert.match(doc, /^6\. 直したものが 0 件なら、公開せずに出力を返して終える。\n7\. 1 件以上なら .*scripts\/publish\.ts/m);
  assert.ok(existsSync(new URL("../scripts/publish.ts", import.meta.url)));
  assert.ok(doc.includes("返された `tree` を TREE として使う"));
  assert.match(doc, /^\| branch \| `refactor\/sweep-<観点>`/m);
  assert.match(doc, /^\| FILE\.\.\. \| 自分が直したファイルだけ。追加・削除を含め、改名は旧パスと新パスを両方指定する \|$/m);
  assert.match(doc, /^\| 件名 \| `\[Chore\] .*観点.*件数。`~\/\.claude\/settings\.json` の `language` で書き、未設定なら英語で書く/m);
  assert.match(doc, /停止したら自動で再送せず、理由、到達段階、判明した worktree・branch・commit・URL と残った変更を利用者に示す。/);
  assert.match(doc, /成功・停止・修正 0 件のいずれでも、作成した worktree と branch は残し、絶対パスと実際のブランチ名を報告する。元の作業ツリーに修正を反映しない/);
  assert.match(doc, /専用 worktree の `branch` と PR の `remoteBranch` を区別して示す/);
  for (const heading of ["直したもの", "一覧", "見なかったもの"]) {
    assert.ok(doc.includes(`| ${heading} |`));
  }
  assert.match(doc, /^\| 本文 \| .*手元の 3 節と分け.*修正内容.*検査.*結果.*制約/m);
  assert.match(doc, /未採用の問題、除外した人のファイル名と理由、未確認の提案は転記しない。/);
  assert.match(doc, /伏せると結果を誤認させる場合は公開せず、利用者に示す。/);
  const publish = doc.split("\n").find((line) => line.startsWith("- 本文を repo 外の BODY_FILE に書く。"));
  assert.ok(publish);
  assert.match(publish, /担当 AI が件名と本文の全文を確認し、確認した本文の SHA-256 を BODY_DIGEST として/);
  assert.ok(publish.includes("`scripts/publish.ts publish TARGET BASE TREE SUBJECT BODY_FILE BODY_DIGEST FILE...` に渡す。"));
});

test("rein connects the sweep skill and publisher to their tests and the skill to prose checks", () => {
  const { dependencies }: { dependencies: { inputs: string[]; tests: string[] }[] } =
    JSON.parse(readFileSync(new URL("../../../.rein.json", import.meta.url), "utf8"));
  const testsFor = (input: string) => dependencies.filter((entry) => entry.inputs.includes(input)).flatMap((entry) => entry.tests);
  const skill = "skills/sweep/SKILL.md";
  const script = "skills/sweep/scripts/publish.ts";
  for (const input of [skill, script]) {
    for (const name of ["publish-contract", "publish"]) {
      assert.ok(testsFor(input).includes(`skills/sweep/tests/${name}.test.ts`), `${input} selects ${name}`);
    }
  }
  for (const name of ["review-assume-unchanged", "review-original-submodule", "review-preparation-stat"]) {
    assert.ok(testsFor(skill).includes(`skills/sweep/tests/${name}.test.ts`), `${skill} selects ${name}`);
  }
  const helper = "skills/sweep/scripts/git-sweep-status";
  for (const name of [
    "review-uninitialized-submodule", "review-status-root-newline",
    "review-hidden-hook-status", "review-status-tempdir", "review-case-collision",
    "review-nested-assume-unchanged", "review-preparation-nested-index", "review-preparation-nested-status",
  ]) {
    assert.ok(testsFor(helper).includes(`skills/sweep/tests/${name}.test.ts`), `${helper} selects ${name}`);
  }
  assert.ok(testsFor(skill).includes("skills/_lib/tests/lib-docs.test.ts"));
  const publisherTests = testsFor(script);
  for (const name of readdirSync(import.meta.dirname)) {
    if (!name.endsWith(".test.ts") || /^(lenses\.|review-(preparation|status)-)/.test(name)) continue;
    assert.ok(publisherTests.includes(`skills/sweep/tests/${name}`), `${script} selects ${name}`);
  }
});

test("preparation detects a clean branch switch and detached HEAD at BASE", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  f.git("branch", "existing-work", f.base);
  for (const [checkout, expected] of [["existing-work", "existing-work"], ["--detach", ""]]) {
    f.git("switch", checkout);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal(f.git("status", "--porcelain"), "");
    assert.equal(f.git("sweep-status"), "");
    const result = f.run("inspect", f.branch, f.base);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(JSON.parse(result.stdout).branch ?? "", expected);
  }
});

test("inspect excludes both ends of a rename and preserves unusual path names without refreshing the index", (t) => {
  const f = setupLinked(t, { original: "before", hidden: "private" });
  assert.deepEqual(f.inspect(f.source), []);
  const renamed = "新\n名 -> x ";
  f.git("-C", f.source, "mv", "original", renamed);
  f.git("-C", f.source, "update-index", "--skip-worktree", "hidden");
  const rows = f.inspect(f.source);
  assert.deepEqual(rows.map(({ path }) => path).sort(), ["hidden", "original", renamed]);
  assert.equal(rows.find(({ path }) => path === "hidden")?.flag, "skip-worktree");
  assert.equal(f.run("inspect", f.branch, f.base).status, 0);
  assert.equal(f.run("inspect", f.branch).status, 2);
  assert.equal(f.run("inspect", "", f.base).status, 2);
});

test("check accepts a clean baseline and rejects an absent command or a different target", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const baseline = f.run("check", f.target, f.base, "--", process.execPath, "-e", 'console.log("baseline")');
  assert.equal(baseline.status, 0, baseline.stdout);
  assert.match(baseline.stderr, /baseline/);
  assert.equal(JSON.parse(baseline.stdout).tree, f.git("rev-parse", "HEAD^{tree}"));
  assert.equal(f.run("check", f.target, f.base, "--").status, 2);
  assert.equal(f.run("check", f.target, f.base, "chosen").status, 2);
  const wrong = f.run("check", "0".repeat(64), f.base, "--", process.execPath, "-e", 'require("fs").writeFileSync("chosen","changed")');
  assert.equal(wrong.status, 1);
  assert.equal(readFileSync(join(f.cwd, "chosen"), "utf8"), "before");
});

test("check preserves the repository command's view of Git replacements", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const tree = f.git("rev-parse", "HEAD^{tree}");
  const replacement = f.git("commit-tree", tree, "-m", "replacement");
  f.git("replace", f.base, replacement);
  const command = ["log", "-1", "--format=%s"];
  const result = f.run("check", f.target, f.base, "--", "git", ...command);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(result.stderr.trim(), f.git(...command));
  assert.equal(JSON.parse(result.stdout).tree, tree);
});

test("check returns only a stable tested tree and distinguishes a rejected edit from a changed checkout", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  writeFileSync(join(f.cwd, "chosen"), "after");
  const check = (code: string) => f.run("check", f.target, f.base, "chosen", "--", process.execPath, "-e", code);
  const success = check('console.log("tested")');
  assert.equal(success.status, 0, success.stdout);
  assert.equal(JSON.parse(success.stdout).tree, JSON.parse(f.tree("chosen").stdout).tree);
  const failed = check("process.exit(4)");
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).reason, "command-failed");
  assert.equal(JSON.parse(failed.stdout).tree, undefined);
  const changed = check('require("fs").writeFileSync("chosen","changed")');
  assert.equal(changed.status, 1);
  assert.equal(JSON.parse(changed.stdout).reason, "check-failed");
  assert.equal(JSON.parse(changed.stdout).tree, undefined);
});

test("check preserves edits made by a failing command and stops for inspection", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const result = f.run("check", f.target, f.base, "--", process.execPath, "-e", 'require("fs").writeFileSync("chosen","unexpected"); process.exit(1)');
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stdout).detail, /Unlisted change/);
  assert.equal(readFileSync(join(f.cwd, "chosen"), "utf8"), "unexpected");
});
