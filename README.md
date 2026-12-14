# tack

tack は、thkt が coding agent と作業するための skill と harness を置く repo である。

## skill

| skill | 説明 |
| --- | --- |
| [`scoping`](skills/scoping/SKILL.md) | 要求、完了条件、検証方法を整理し、合意した範囲を GitHub Issue にする。 |
| [`implement`](skills/implement/SKILL.md) | 合意済みの GitHub Issue を `launch.ts` で実装、検証、レビューし、draft PR の公開、CI の確認、ready への切り替えまで進める。 |
| [`use-cli-scout`](skills/use-cli-scout/SKILL.md) | `scout` で、web の検索、渡された URL の取得、最新の文書の確認、GitHub の repo の調査をする。 |
| [`use-cli-recall`](skills/use-cli-recall/SKILL.md) | `recall` で、索引を作った過去の session から以前の決定と繰り返す問題を探し、module に初めて触れるときの経緯を取り戻す。 |
| [`sweep`](skills/sweep/SKILL.md) | 定義済みの 8 観点か自由記述から 1 つを選んでコードを点検し、根拠と検証案を file:line 付きで返す。選んだ指摘は `/scoping` へ渡す。 |

## 要るもの

| 道具 | 使う skill |
| --- | --- |
| `bun` | `scoping`、`implement`、`sweep`、`use-cli-scout` の script |
| `git` | `scoping`、`implement`、`sweep` |
| 認証を済ませた `gh` | `scoping`、`implement` |
| `claude`（Claude Code の CLI） | `implement` を Claude Code から呼ぶとき。`launch.ts` が、実装とレビューの session を `claude` で起動する |
| `codex`（Codex の CLI） | `implement` を Codex から呼ぶとき。`launch.ts` が、実装とレビューの session を `codex` で起動する |
| `agy`（Antigravity CLI） | `implement` を agy から呼ぶとき。`launch.ts` が、実装とレビューの session を `agy` で起動する |
| `scout` | `use-cli-scout` と、`scoping` の出典の確認 |
| `xr` | `use-cli-scout` で X の投稿や記事を読むとき |
| `recall` | `use-cli-recall` |

画面を撮影する場合は tack のルートで `bun install --frozen-lockfile` と `bun run playwright install --only-shell chromium` を実行する。対象 repo には撮影用の依存を入れない。

## 入れ方

tack を clone し、repo のルートで使う agent を `agent=codex`、`agent=claude`、`agent=agy` のいずれかで指定してから、次を実行する。既存の設定は先に確認し、必要な内容を残す。リンク先はこの作業ツリーなので、編集や branch の切り替えはすぐに反映される。

```sh
(
  set -e
  case "$agent" in
    claude) skills=~/.claude/skills; rules=~/.claude/rules/global.md ;;
    codex)  skills=~/.agents/skills; rules=~/.codex/AGENTS.md ;;
    agy)    skills=~/.gemini/config/skills; rules=~/.gemini/AGENTS.md ;;
    *) echo "agent=claude, agent=codex, agent=agy のいずれかを指定する" >&2; exit 1 ;;
  esac
  mkdir -p "$skills" "${rules%/*}"
  for name in scoping implement use-cli-scout use-cli-recall sweep; do
    ln -s "$PWD/skills/$name" "$skills/"
  done
  ln -s "$PWD/global/AGENTS.md" "$rules"
  if [ "$agent" = claude ]; then
    ln -s "$PWD/global/settings.json" ~/.claude/
    ln -s "$PWD/hooks" ~/.claude/
  fi
)
```

## 確かめた範囲

- 空のホームで 3 通りの手順を実行し、各リンクの読み先をテストしている。実際の agent が読み込むことを確かめたのは、macOS の Claude Code 2.1.334 と codex-cli 0.173.0 では `scoping` と `implement`、agy 1.5.25 では 5 つの skill と全体の指示である。
- `implement` の `launch.ts` が起動する `agy` について、CLI のオプション、git worktree の中での sandbox、2 つのレビューを並列に起動できることは、macOS の agy 1.5.25 で確かめた。実物の `agy` で `launch.ts` を 1 巡させることは、確かめていない。
- pi と Cantle は、確かめていない。

## 開発

`bun install` で依存を入れる。コードやテストを変えたら、commit の前と作業を終える前に `bun run check:feedback` を走らせる。assurance のテストや、影響を判断できない変更では、`bun run check` も走らせる。

[状態遷移と検証範囲](proofs/README.md) に、再開・再検査の判定順と反例をまとめた。elan と Lean 4.36.0 があれば `bun run check:proofs` で証明と再検査の照合を実行できる。

license は MIT である（[LICENSE](LICENSE)）。
