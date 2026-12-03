# tack

tack は、thkt が coding agent と作業するための skill と harness を置く repo である。

## skill

| skill | 説明 |
| --- | --- |
| [`reword`](skills/reword/SKILL.md) | 平易な日常の言葉で書かれた依頼文を、用語集の精確な語に書き直す。 |
| [`scoping`](skills/scoping/SKILL.md) | 要求、完了条件、検証方法を整理し、合意した範囲を GitHub Issue にする。 |
| [`implement`](skills/implement/SKILL.md) | 合意済みの GitHub Issue を `launch.ts` で実装、検証、レビューし、draft PR の公開、CI の確認、ready への切り替えまで進める。 |
| [`use-cli-scout`](skills/use-cli-scout/SKILL.md) | `scout` で、web の検索、渡された URL の取得、最新の文書の確認、GitHub の repo の調査をする。 |
| [`use-cli-recall`](skills/use-cli-recall/SKILL.md) | `recall` で、索引を作った過去の session から以前の決定と繰り返す問題を探し、module に初めて触れるときの経緯を取り戻す。 |

## 要るもの

| 道具 | 使う skill |
| --- | --- |
| `bun` | `scoping` と `implement` の script |
| `git` と、認証を済ませた `gh` | `scoping` と `implement` |
| `claude`（Claude Code の CLI） | `implement` を Claude Code から呼ぶとき。`launch.ts` が、実装とレビューの session を `claude` で起動する |
| `codex`（Codex の CLI） | `implement` を Codex から呼ぶとき。`launch.ts` が、実装とレビューの session を `codex` で起動する |
| `scout` | `use-cli-scout` と、`scoping` の出典の確認 |
| `recall` | `use-cli-recall` |

## 入れ方

1. tack を clone する。clone した場所を、以下では `<tack>` と書く。
2. 使う agent の skill の directory に、tack の skill の directory への symlink を張る。

Claude Code では、次の 3 行を実行する。

```sh
ln -s <tack>/skills/reword ~/.claude/skills/reword
ln -s <tack>/skills/scoping ~/.claude/skills/scoping
ln -s <tack>/skills/implement ~/.claude/skills/implement
```

Codex では、次の 4 行を実行する。

```sh
ln -s <tack>/skills/reword ~/.agents/skills/reword
ln -s <tack>/skills/scoping ~/.agents/skills/scoping
ln -s <tack>/skills/implement ~/.agents/skills/implement
ln -s <tack>/rules ~/.agents/rules
```

symlink を張るときは、次の 2 点に注意する。

- symlink の先は、`<tack>` の作業 tree である。そのため、`<tack>` で branch を切り替えたり編集したりすると、その内容がすぐ skill として読まれる。
- `scoping` と `implement` は、`rules/` の 3 つの文書（`DOCUMENTS.md`、`PROSE.md`、`SOURCING.md`）へ相対リンクを持つ。Claude Code は、このリンクを `~/.claude/rules/` の下の同じ名前のファイルとして読む。`~/.claude/rules` が無い環境では、`ln -s <tack>/rules ~/.claude/rules` を張る。

## 確かめた範囲

- 上の手順は、macOS の Claude Code 2.1.334 と codex-cli 0.173.0 で確かめた。
- pi と Cantle は、確かめていない。

## 開発

`bun install` で依存を入れる。コードやテストを変えたら、commit の前と作業を終える前に `bun run check:feedback` を走らせる。assurance のテストや、影響を判断できない変更では、`bun run check` も走らせる。

license は MIT である（[LICENSE](LICENSE)）。
