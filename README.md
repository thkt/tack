# tack

tack は、thkt が coding agent と作業するための skill と harness を置く repo である。

## skill

| skill | 説明 |
| --- | --- |
| [`scoping`](skills/scoping/SKILL.md) | 要求、完了条件、検証方法を整理し、合意した範囲を GitHub Issue にする。 |
| [`implement`](skills/implement/SKILL.md) | 合意済みの GitHub Issue を `launch.ts` で実装、検証、レビューし、draft PR の公開、CI の確認、ready への切り替えまで進める。 |
| [`use-cli-scout`](skills/use-cli-scout/SKILL.md) | `scout` で、web の検索、渡された URL の取得、最新の文書の確認、GitHub の repo の調査をする。 |
| [`use-cli-recall`](skills/use-cli-recall/SKILL.md) | `recall` で、索引を作った過去の session から以前の決定と繰り返す問題を探し、module に初めて触れるときの経緯を取り戻す。 |
| [`check-concurrency`](skills/check-concurrency/SKILL.md) | 並行や非同期のコードで、event の順序が指定した振る舞いを壊すかを、範囲を区切った探索と、実装での再現で確かめる。 |
| [`sweep`](skills/sweep/SKILL.md) | コードベース全体を1つの観点で総点検し、確実なものは直し、残りは file:line の一覧で返す。 |

## 要るもの

| 道具 | 使う skill |
| --- | --- |
| `bun` | `scoping`、`implement` の script |
| `git` と、認証を済ませた `gh` | `scoping`、`implement`、`sweep` |
| `claude`（Claude Code の CLI） | `implement` を Claude Code から呼ぶとき。`launch.ts` が、実装とレビューの session を `claude` で起動する |
| `codex`（Codex の CLI） | `implement` を Codex から呼ぶとき。`launch.ts` が、実装とレビューの session を `codex` で起動する |
| `agy`（Antigravity CLI） | `implement` を agy から呼ぶとき。`launch.ts` が、実装とレビューの session を `agy` で起動する |
| `scout` | `use-cli-scout` と、`scoping` の出典の確認 |
| `recall` | `use-cli-recall` |

## 入れ方

1. tack を clone する。clone した場所を、以下では `<tack>` と書く。
2. 使う agent の skill の directory に、tack の skill の directory への symlink を張る。

Claude Code では、次の 8 行を実行する。

```sh
ln -s <tack>/skills/scoping ~/.claude/skills/scoping
ln -s <tack>/skills/implement ~/.claude/skills/implement
ln -s <tack>/skills/use-cli-scout ~/.claude/skills/use-cli-scout
ln -s <tack>/skills/use-cli-recall ~/.claude/skills/use-cli-recall
ln -s <tack>/skills/check-concurrency ~/.claude/skills/check-concurrency
ln -s <tack>/skills/sweep ~/.claude/skills/sweep
mkdir -p ~/.claude/skills/_lib
ln -s <tack>/skills/_lib/publish.md ~/.claude/skills/_lib/publish.md
```

Codex では、次の 9 行を実行する。

```sh
ln -s <tack>/skills/scoping ~/.agents/skills/scoping
ln -s <tack>/skills/implement ~/.agents/skills/implement
ln -s <tack>/skills/use-cli-scout ~/.agents/skills/use-cli-scout
ln -s <tack>/skills/use-cli-recall ~/.agents/skills/use-cli-recall
ln -s <tack>/skills/check-concurrency ~/.agents/skills/check-concurrency
ln -s <tack>/skills/sweep ~/.agents/skills/sweep
mkdir -p ~/.agents/skills/_lib
ln -s <tack>/skills/_lib/publish.md ~/.agents/skills/_lib/publish.md
ln -s <tack>/rules ~/.agents/rules
```

agy（Antigravity CLI）では、次の 9 行を実行する。

```sh
ln -s <tack>/skills/scoping ~/.gemini/config/skills/scoping
ln -s <tack>/skills/implement ~/.gemini/config/skills/implement
ln -s <tack>/skills/use-cli-scout ~/.gemini/config/skills/use-cli-scout
ln -s <tack>/skills/use-cli-recall ~/.gemini/config/skills/use-cli-recall
ln -s <tack>/skills/check-concurrency ~/.gemini/config/skills/check-concurrency
ln -s <tack>/skills/sweep ~/.gemini/config/skills/sweep
mkdir -p ~/.gemini/config/skills/_lib
ln -s <tack>/skills/_lib/publish.md ~/.gemini/config/skills/_lib/publish.md
ln -s <tack>/rules ~/.gemini/config/rules
```

3. tack の `rules/` の各ファイルの symlink を、`~/.claude/rules/` の同じ相対 path に張る。`global/AGENTS.md` の rules の案内は、rules を `~/.claude/rules/` の path で指すので、Claude Code を使わず Codex や agy だけを使う環境でも、この symlink を張る。

```sh
mkdir -p ~/.claude/rules/core ~/.claude/rules/conventions ~/.claude/rules/development
ln -s <tack>/rules/core/BOUNDARIES.md ~/.claude/rules/core/BOUNDARIES.md
ln -s <tack>/rules/core/OPERATION.md ~/.claude/rules/core/OPERATION.md
ln -s <tack>/rules/core/PREFLIGHT.md ~/.claude/rules/core/PREFLIGHT.md
ln -s <tack>/rules/conventions/MARKDOWN.md ~/.claude/rules/conventions/MARKDOWN.md
ln -s <tack>/rules/conventions/PROSE.md ~/.claude/rules/conventions/PROSE.md
ln -s <tack>/rules/conventions/SKILLS.md ~/.claude/rules/conventions/SKILLS.md
ln -s <tack>/rules/conventions/SKILL_REFACTOR.md ~/.claude/rules/conventions/SKILL_REFACTOR.md
ln -s <tack>/rules/development/BUN.md ~/.claude/rules/development/BUN.md
ln -s <tack>/rules/development/E2E.md ~/.claude/rules/development/E2E.md
ln -s <tack>/rules/development/SOURCING.md ~/.claude/rules/development/SOURCING.md
ln -s <tack>/rules/development/TESTING.md ~/.claude/rules/development/TESTING.md
ln -s <tack>/rules/development/TIDYINGS.md ~/.claude/rules/development/TIDYINGS.md
ln -s <tack>/rules/development/TOOLS.md ~/.claude/rules/development/TOOLS.md
```

4. 3 つの agent が読む全体の指示を、`<tack>/global/AGENTS.md` への symlink にする。Claude Code は `~/.claude/rules/global.md` を、Codex は `~/.codex/AGENTS.md` を、agy は `~/.gemini/AGENTS.md` を読む。

```sh
ln -s <tack>/global/AGENTS.md ~/.claude/rules/global.md
ln -s <tack>/global/AGENTS.md ~/.codex/AGENTS.md
ln -s <tack>/global/AGENTS.md ~/.gemini/AGENTS.md
```

Claude Code だけが読む指示は、`~/.claude/CLAUDE.md` を `<tack>/global/CLAUDE.md` への symlink にして読ませる。

```sh
ln -s <tack>/global/CLAUDE.md ~/.claude/CLAUDE.md
```

symlink を張るときは、次の 3 点に注意する。

- symlink の先は、`<tack>` の作業 tree である。そのため、`<tack>` で branch を切り替えたり編集したりすると、その内容がすぐ skill として読まれる。
- `scoping`、`implement`、`_lib/publish.md` は、`rules/` の 2 つの文書（`PROSE.md`、`SOURCING.md`）へ相対リンクを持つ。`scoping` は 2 つすべてへ、`implement` は `PROSE.md` へ、`_lib/publish.md` は `PROSE.md` へリンクする。Claude Code は、このリンクを `~/.claude/rules/` の下の同じ名前のファイルとして読む。3 の symlink が、そのファイルを用意する。agy はこのリンクを `~/.gemini/config/rules/` の下の同じ名前のファイルとして読む。2 の agy の rules の symlink が、そのファイルを用意する。
- `sweep` は、`../_lib/publish.md` へ相対リンクを持つ。このリンクを skill の symlink の置き場から辿っても読めるように、2 で `_lib/publish.md` の symlink を張る。

## 確かめた範囲

- 2 の `scoping` と `implement` の symlink は、macOS の Claude Code 2.1.334 と codex-cli 0.173.0 で確かめた。
- 2 のほかの 4 つの skill の symlink と、3 と 4 の手順は、Claude Code と Codex のどちらでも確かめていない。
- 2 の agy の 6 つの skill と `_lib/publish.md` と rules の symlink、4 の `~/.gemini/AGENTS.md` の symlink は、macOS の agy 1.5.25 で確かめた。
- `implement` の `launch.ts` が起動する `agy` について、CLI のオプション、git worktree の中での sandbox、2 つのレビューを並列に起動できることは、macOS の agy 1.5.25 で確かめた。実物の `agy` で `launch.ts` を 1 巡させることは、確かめていない。
- pi と Cantle は、確かめていない。

## 開発

`bun install` で依存を入れる。コードやテストを変えたら、commit の前と作業を終える前に `bun run check:feedback` を走らせる。assurance のテストや、影響を判断できない変更では、`bun run check` も走らせる。

license は MIT である（[LICENSE](LICENSE)）。
