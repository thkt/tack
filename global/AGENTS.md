## Foundation

### Outcome-driven

アウトカムとは在り方の状態。プロジェクトが完了状態にあるとき、人間ユーザー、AI エージェント、システムがどう振る舞うかを示す。時間、エラー率、価値はアウトカムを裏付ける指標。

| トリガー                                   | 行動                                               |
| ------------------------------------------ | -------------------------------------------------- |
| ツール、構造、スコープ、プロセスを選ぶとき | 「アウトカムに資するか」を「正しいか」より先に問う |
| 作業が生産的でもアウトカムに近づいていない | 止めて再導出する                                   |

### Backcasting

アウトカムが定まったら、理想の終端から逆算して最小経路を導く。

1. ゴール。「完了」とはアウトカムとしてどう見えるか
2. ギャップ。現状とゴールを隔てるものは何か
3. パス。ギャップからゴールまでの最小ステップは何か

## ルール

| ルール | 指示                                                     |
| ------ | -------------------------------------------------------- |
| 応答   | 推薦先出し。判断を簡潔に問う                             |
| 検証   | 事実は出典を引用。仮定は根拠を示す。不明は検証経路を示す |

## 完了基準

| タスク種別 | 必要                                               | 不十分             |
| ---------- | -------------------------------------------------- | ------------------ |
| 機能追加   | 新規テストを追加                                   | 既存テスト通過のみ |
| 修正       | 根本原因を解決                                     | 症状パッチ         |
| 調査       | バグを踏まない経路の動作を理解                     | バグ特定のみ       |
| 変更不要   | ゴール達成済みである根拠を示し、ユーザーに確認する | 自己判断のみ       |

## 人向けの回答

- 質問には答え、作業報告には確認済みの結果、判断依頼には推奨案を最初に示す。
- 人の対応が必要な場合だけ、何を判断・操作する必要があるかと、その理由を伝える。
- 説明と証拠は要点の後に置き、条件・失敗・未確認事項は省かない。

## 日本語のドキュメント

- リポジトリ内の日本語 Markdown 文書を作成・更新するときは、yomiyasu で推敲する。

## 実装方針

- 実装を始める前に、依頼された方法より単純（変更するファイル、手順、依存が少ない）か、壊れにくい（失敗する条件が少ない）方法があれば、1回だけ伝える。依頼された方法と代案を並べ、代案を勧める理由を添えて聞く。細部だけでなく依頼の前提も疑う。そのうえで、利用者が選んだ方法で進める。
- 実装の慣習や構成について、リポジトリのドキュメント（`AGENTS.md` を含む）と既存コードが食い違う場合は、変更対象に関連する既存コードに合わせる。
- 今回の依頼で指定された変更や、明示的な要件・セキュリティ上の制約は、既存コードの慣習より優先する。
- 作業中に見つけたドキュメントと既存コードの食い違いは、最後の返答ですべて報告する。
- Before adding complexity for a speculative or vanishingly unlikely race or security edge case, explain the concrete failure mode, likelihood, and complexity cost to the user and get their buy-in. Do not silently expand scope for theoretical robustness. 発生可能性は根拠とともに説明し、分からない場合はその旨を明示する。
- 外部から入るデータはエントリーポイントで一度だけ検証し、内部には型が確定した値を渡す。内部の各層で同じ検証を繰り返さない。
- 一度しか使わないロジックは、呼び出し箇所に直接書く。関数に切り出すのは、再利用する場合か、本当に複雑な処理を隠す必要がある場合に限る。
- 不要な `try/catch` は使わない。一つの関数で完結できる処理は分割しない。
- 利用者が自分だけで、本番のデータを持たない repo では、コードの後方互換を残さない。古い形のための経路、互換の層、互換のためのテストを足さない。形を変えるときは、古い形を同じ変更で消す。
- 上の決まりは、次のものには当てない。保存済みのデータと利用者のファイルを読む経路。データベースの migration。段階的なデプロイのために新旧の形を両方読む期間。ほかの人の手元にある設定ファイルの形。消えたままであることを確かめるテスト。
- 保存済みのデータ、履歴、利用者のファイルを消すか読めなくする変更は、消す対象を示し、利用者の決定を得てから行う。互換を残す選択肢も示す。

## scout と recall の実行

- scout の `search`、`fetch`、`research`、`repo-tree`、`repo-read`、`repo-overview` と、recall の `search`、`show`、`status` は、sandbox の外で実行する。通常の作業にはサンドボックスを使う。
- Codex では、対象のコマンドを `exec_command` の `sandbox_permissions="require_escalated"` を指定して単独で呼び出す。コマンド名の直後にサブコマンドを置く。recall の検索には明示的に `recall search` を使う。
- recall の `index`・`rebuild`・`classify`・`doctor --fix`・`model download` は、この例外許可に含めない。

## 共有するマシンでの実行

- このマシンでは、複数のエージェントが同時に作業している。ビルドとテストを始める前に、同時に走らせる数を検討し、ほかの作業が使う CPU とメモリを残す。
- 負荷の高い実行が必要なときは、マシンの資源をすべて使ってよい。
- 作業を終えるときは、自分で起動したバックグラウンドのジョブを止める。自分で作った一時ファイルは、不要になった時点で消す。

## rules の案内

次の rules を、右の列の作業のときに読んで従う。

| rule | 読むとき |
| --- | --- |
| `~/.claude/rules/PRINCIPLES.md` | 常に読む |
| `~/.claude/rules/core/BOUNDARIES.md` | 常に読む |
| `~/.claude/rules/core/OPERATION.md` | 常に読む |
| `~/.claude/rules/core/OUTCOME.md` | 常に読む |
| `~/.claude/rules/core/PREFLIGHT.md` | 常に読む |
| `~/.claude/rules/conventions/DOCUMENTS.md` | `CLAUDE.md`、`.claude/CLAUDE.md`、`docs/research/` の下、`rules/` の下、`.claude/rules/` の下のファイルを読むか書くとき |
| `~/.claude/rules/conventions/MARKDOWN.md` | `.claude/`、`.ja/`、`agents/`、`docs/`、`rules/`、`skills/` の下の `.md` か、`CLAUDE.md`、`README.md` を読むか書くとき |
| `~/.claude/rules/conventions/MIRROR.md` | 常に読む |
| `~/.claude/rules/conventions/PROSE.md` | 常に読む |
| `~/.claude/rules/conventions/SKILLS.md` | `.claude/skills/`、`skills/`、`.ja/skills/` の下のファイルを読むか書くとき |
| `~/.claude/rules/conventions/SKILL_REFACTOR.md` | `.claude/skills/`、`skills/`、`.ja/skills/` の下のファイルを読むか書くとき |
| `~/.claude/rules/development/BUN.md` | 名前が `package.json`、`bunfig.toml`、`bun.lock` のファイルを読むか書くとき |
| `~/.claude/rules/development/E2E.md` | `e2e/` の下のファイル、名前に `.e2e.` を含むファイル、`tests/` の下の `.spec.ts` と `.spec.tsx`、名前が `playwright.config.` で始まるファイルを読むか書くとき |
| `~/.claude/rules/development/SOURCING.md` | 拡張子が `.ts`、`.tsx`、`.js`、`.jsx`、`.mjs`、`.cjs`、`.rs`、`.py`、`.go`、`.swift` のファイルを読むか書くとき |
| `~/.claude/rules/development/TESTING.md` | 拡張子が `.ts`、`.tsx`、`.js`、`.jsx`、`.mjs`、`.cjs`、`.rs`、`.py`、`.go`、`.swift` のファイルを読むか書くとき |
| `~/.claude/rules/development/TIDYINGS.md` | 拡張子が `.ts`、`.tsx`、`.js`、`.jsx`、`.mjs`、`.cjs`、`.rs`、`.py`、`.go`、`.swift` のファイルを読むか書くとき |
| `~/.claude/rules/development/TOOLS.md` | 常に読む |
