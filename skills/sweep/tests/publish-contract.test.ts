/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("sweep names its publisher, branch, subject and separate public body", () => {
  const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  assert.match(doc, /`git sweep-status` を実行するときだけ、この SKILL\.md から見た `scripts\/` の絶対パスを PATH の先頭に置く。/);
  assert.match(doc, /`scripts\/git-sweep-status`/);
  assert.ok(existsSync(new URL("../scripts/git-sweep-status", import.meta.url)));
  assert.match(doc, /^1\. `git --no-replace-objects --no-optional-locks -c core\.fileMode=true -c core\.symlinks=true -c core\.ignoreCase=false status --porcelain -uall --ignore-submodules=none` と `git sweep-status` .*変更のあるファイルは改名の両端も含めて対象から外し/m);
  assert.match(doc, /^1\. .*`git --no-optional-locks ls-files -v -z --full-name` .*小文字.*`S`.*対象から外す/m);
  const before = doc.match(/^4\. [\s\S]*?(?=^5\. )/m)?.[0];
  assert.ok(before);
  assert.match(before, /最初の修正の前に元の repo で `scripts\/publish\.ts start BRANCH` を実行する/);
  assert.match(before, /返された repo が依頼先で、HEAD が origin の既定ブランチの先端（BASE）に一致することを確かめる/);
  assert.match(before, /不明・不一致なら直さずに止める/);
  assert.match(before, /候補がなければ worktree を作らない/);
  assert.match(before, /TARGET、BASE と start が返した branch を控え/);
  assert.match(before, /依存関係を用意する。.*`git branch --show-current` .*空（detached HEAD）.*控えた branch と異なる場合は、修正も公開もしない/);
  assert.match(before, /修正前の検査から公開まで専用 worktree だけで行う/);
  assert.match(before, /repo 相対パスで.*候補を確認し直す/);
  assert.match(before, /依存関係.*元の index、未 commit の変更、秘密はコピーしない/);
  assert.match(before, /依存関係を用意する。.*HEAD が BASE と一致することを確認し、`git sweep-status`/);
  assert.match(before, /依存関係を用意する。.*`git sweep-status` と `git --no-replace-objects --no-optional-locks -c core\.fileMode=true -c core\.symlinks=true -c core\.ignoreCase=false status --porcelain -uall --ignore-submodules=none` のどちらかで意図しない変更/);
  assert.match(before, /意図しない変更.*準備や検査ができない場合は、修正も公開もしない/);
  assert.match(before, /依存関係を用意する。[^\n]*\n.*専用 worktree のルートで `git --no-optional-locks ls-files -v -z --full-name` .*小文字.*`S`.*修正も公開もしない/);
  assert.match(before, /対象 repo の `check:feedback` を実行する。`check:feedback` が無い repo では、テストを実行する/);
  assert.match(before, /この検査が落ちたら、何も直さず、すべての候補を一覧に回し/);
  assert.match(before, /直す候補を 1 つずつ直し、そのたびに同じ検査を実行する。落ちたら、自分のその修正だけを戻して一覧に回す/);
  assert.match(doc, /^6\. 直したものが 0 件なら、公開せずに出力を返して終える。\n7\. 1 件以上なら .*scripts\/publish\.ts/m);
  assert.ok(existsSync(new URL("../scripts/publish.ts", import.meta.url)));
  assert.match(doc, /^- 最終検査の直前と直後に同じ `scripts\/publish\.ts tree TARGET BASE FILE\.\.\.` を実行する。.*検査に通り、前後の TREE が一致したときだけ先へ進む。/m);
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
  for (const name of [
    "review-uninitialized-submodule", "review-checkout-whitespace", "review-nested-assume-unchanged", "review-preflight-head-report",
    "review-detached-head-report", "review-preflight-renamed-head", "review-recreated-branch-at-commit",
    "review-checkout-commit", "review-recreated-commit-branch",
    "review-renamed-checkout", "review-checkout-rename",
    "review-renamed-commit", "review-deleted-directory", "review-body-final-newline", "review-body-nul", "review-original-submodule",
    "review-selected-index", "review-hidden-hook-status",
    "review-split-index", "review-failure-status", "review-case-collision",
    "review-path-bytes", "review-path-decoding",
    "review-selected-late-edit", "review-inspection-failure-branch", "review-real-index-unlisted", "review-selected-temporary-index",
    "review-index-hook-unlisted", "review-tree-late-unlisted", "review-tree-checkout-change",
    "review-dangling-branch", "review-start-index-hook",
    "review-unborn-branch", "review-original-replacement", "review-hook-output",
    "review-original-filemode", "review-original-mode", "review-symlink-mode",
    "review-filemode", "review-unreadable-directory",
    "review-assume-unchanged", "review-index-descendant", "review-pre-push-tracking", "review-pre-push-rename",
    "review-successful-push-rename",
    "review-checkout-directory", "review-commit-head", "review-remote-ref-suffix", "review-stale-tracking",
    "invalid-base", "replacement-base", "review-replace", "review-root-space", "review-symlink-parent", "review-push-source", "review-tracking-main", "review-tracking-tag",
  ]) {
    assert.ok(testsFor(script).includes(`skills/sweep/tests/${name}.test.ts`), `${script} selects ${name}`);
  }
});

test("preparation detects a clean branch switch and detached HEAD at BASE", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  const command = doc.match(/依存関係を用意する。.*?`git (branch --show-current)`/);
  f.git("branch", "existing-work", f.base);
  for (const [checkout, expected] of [["existing-work", "existing-work"], ["--detach", ""]]) {
    f.git("switch", checkout);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal(f.git("status", "--porcelain"), "");
    assert.equal(f.git("sweep-status"), "");
    assert.ok(command);
    const actual = f.git(...command[1].split(" "));
    assert.equal(actual, expected);
    assert.notEqual(actual, f.branch);
  }
});
