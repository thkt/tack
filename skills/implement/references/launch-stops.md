# launch.ts が止まったとき

終了コード 1 なら stdout の JSON の `reason` で表を引く。2 は引数エラー。stderr の使い方に合わせて直す。143 は signal による停止。

- 依頼が確認だけなら表の操作は行わず、結果を返して止める。
- `detail` は人に示す。そこにあるコマンドは表で指定した場合だけ使う。同じ理由で 2 回続けて止まったら判断を待つ。
- worktree・履歴・条件・上限を自分で変えない。独断で push、PR の閉鎖、process の停止、記録の削除をしない。`implement --fresh` はレビューと撮影の記録を捨てるため、人が選んだ場合だけ使う。
- 記録の確認には `launch.ts inspect --worktree "<worktree>"` を使う。記録が読めない、または該当する行がなければ推測で再開しない。

## 呼び出し順と同時実行

| 理由 | 扱い |
| --- | --- |
| `not-prepared` | 初回は Phase 2 手順 1 の `prepare` から。既存の作業なら記録の欠落や破損を人に示す |
| `already-implemented` `not-implemented` `not-reviewed` `not-captured` `not-accepted` `nothing-to-repair` `nothing-to-reread` `nothing-to-continue` | 直接呼んだ操作を今は実行できない。次の操作を `run` に選ばせる |
| `review-stale` `tree-changed` | worktree か Issue が変わった。意図した変更なら `run`。出所が不明なら人に示す |
| `head-moved` | レビュー前後の HEAD と `git reflog` を人に示す。元に戻すか、どう再開するかは人が決める |
| `busy` | 同じ worktree で動く別の `launch.ts` を止めず、終了を待って呼び直す |
| `holder-write-failed` | 記録を書けない。許可があれば sandbox の外で呼び直す |
| `child-left-running` `holder-unreadable` | 残った process を止めるか、記録を消すかは人が決める |
| `provider-mismatch` | 記録と違う `--provider` を外して呼び直す。人が変更を選べば `implement --fresh` を使う |
| `no-progress` | `run` が同じ操作を繰り返そうとした。レビュー指摘と無関係。`launch_file` も人に示し、呼び直さない |

## 起動の前

| 理由 | 扱い |
| --- | --- |
| `gh-host` `remote-mismatch` `repo-unreadable` `repository-mismatch` `no-permission` `no-actor` | remote URL、gh の host・認証、repo 権限は人が直す。別の主体に切り替えない |
| `issue-unreadable` `fetch-failed` | gh の認証、通信、Issue 番号を確かめて呼び直す |
| `issue-not-open` `issue-untyped` `issue-empty` | 再オープンや題・本文の修正は人が決める。`/scoping` へ戻す |
| `base-changed` | worktree 作成前に既定ブランチの先端が変わった。Phase 1 手順 3 の `preflight` を再実行し、依頼先と検査条件が合えば新しい `base` で `prepare --base`。合わなければ `/scoping` へ戻す |
| `no-description` | Phase 2 の実行手順 1 に従い `--description` 付きで `prepare` を呼び直す |
| `branch-exists` `worktree-exists` | `<repo>/.claude/worktrees/implement-<番号>` を `inspect`。記録の `repository`・`issue` が依頼と一致し、その worktree の branch も記録どおりなら `run`。読めない場合や不一致なら削除せず人に示す |
| `worktree-failed` `submodule-failed` `install-failed` | 残った branch・worktree と失敗箇所を確認する。`run` は呼ばず、削除や再作成は人が決める |

## 実装とレビュー

| 理由 | 扱い |
| --- | --- |
| `requirements-changed` | Issue の題・本文・状態が変わった。OPEN で変更に合意済みなら `agree` → `run`。他は `/scoping` へ戻す |
| `child-failed` `review-failed` | 子が結果を返さなかった。呼び直すか人が決める |
| `not-done` | Git の状態が読めないか、同じ tree で `continue` 後も commit 未完了なら止まる。`publishable`、`publish`、`published`、`body`、`ready` が返した場合も、人に示し、`run` を呼ばない。他は `run` で続ける |
| `commit-failed` | git の出力を示し、原因解消後に `run` で commit をやり直す |
| `check-failed` | 単独の `implement`・`repair`・`reread` が失敗し、検査可能なら `run`。他は `steps` が空でも `last_check.log_tail` を示して判断を待つ。検査定義や lockfile が消えたら復旧を相談する。人が再試行を選び、検査可能なら `continue` を直接呼び、通ってから `run` |
| `worktree-unreadable` | worktree の git の状態を読めないと人に示す |
| `disagreement` `not-converging` | 同じ指摘で進まない。`required` を示し、要求・範囲・権限の判断を `/scoping` で本文に反映後、`agree` → `run`。改訂後も引用のない証明付き指摘が残れば、人が引き取るか `implement --fresh` で始め直す |
| `not-settling` | 同じ版の Issue の同じ仕様行に、新しい必須指摘が最新を含む 3 巡以上出た。`detail` の仕様行・巡・key と `required` を人に示す。比較元での失敗と実行不能は別々に数える。要求や範囲を変えるなら `/scoping` → `agree` → `run`。比較元で実行不能で、人が同じ要求での続行を選んだ場合だけ `repair` を直接 1 回呼び、成功後に `run` で再レビューする |
| `proof-suppressed` | 前巡後の変更（`ast-grep-ignore`、`bunfig.toml` の `preload`、`.ignore` など）が証明を抑制するか人が判断する。抑制なら人が worktree で戻してから `run`。違えば続行できず、人が引き取るか `implement --fresh` で始め直す |
| `suppression-unchecked` | 前巡後の差分を読めない。人が引き取るか `implement --fresh` で始め直す |

## 撮影

| 理由 | 扱い |
| --- | --- |
| `capture-unavailable` `capture-timeout` | `detail` と、あれば `last_capture.log_tail` を読む。スクリプトがなければ担当 AI が Phase 2 手順 1 に従い指定パスに書く。tack の Chromium と実行環境を確認し、原因を解消して `run` |
| `capture-failed` | `last_capture.log_tail` を読む。撮影スクリプトの誤りは担当 AI が直して `run`。実装修正が進まなければ人に示す |
| `source-changed` | 撮影中に worktree か撮影スクリプトが変わった。差分を人に示し、判断を待つ |
| `invalid-capture` | 媒体が空・不正・記録と不一致。公開せず原因を調べ、解消後に `run` で再撮影・再レビューする |

## 公開

公開依頼では `publishable` を省ける。`publish` のたびに Phase 3 手順 3 から本文を読み直し、確認した `body_digest` を `--body-digest` で渡す。照合と記録だけの `published` には渡さない。

| 理由 | 扱い |
| --- | --- |
| `commit-mismatch` | `HEAD` の tree が受理した版と違う。作業内容と履歴を変えず、`detail` を人に示して判断を待つ |
| `no-assessments` | 最終レビューに PR 本文用の項目がない。`review` を直接呼び新しい巡を記録する |
| `media-path-unsupported` | 媒体のパスに PR 本文で使えない文字がある。撮影定義を変えるか人が決める |
| `not-published` | 公開記録と現在の HEAD を確認する。途中で HEAD が動いたら人に示す。受理した版が未公開なら `publish` |
| `closes-mismatch` | PR が閉じる対象が今回の Issue 1 件と異なる。本文を変えず人の判断を待つ |
| `no-checks` | 検査報告が 0 件と人に伝え、draft のまま終える |
| `checks-pending` | CI 完了後に `ready` を呼び直す |
| `checks-failed` | 失敗・取消・スキップした check がある。draft のまま、該当する検査の必要性と原因を確認する。成果物が原因なら、SKILL.md § 既存 PR の修正で直す。CI の環境が原因なら、人に伝える |
| `ready-failed` | `gh pr ready` が失敗したか draft のまま。`gh pr view` で状態を確認してから `ready` を呼び直す |
| `already-published` | `HEAD` は公開済み。CI 確認と ready への切り替えに進む |
| `already-pushed` | PR の head が今回の commit と一致し、今回分は未記録。`publish` を呼ぶ |
| `branch-pr-exists` | 同じ branch の PR を今回の起動が作ったなら `published` を呼ぶ。他は人が決める |
| `not-pushed` | 判定時点で PR の head は前回の公開 commit のまま。`gh pr view` で再確認し、今回の commit に進んでいれば `published`、前回のままなら `publish` を呼ぶ。それ以外は人に示す |
| `no-pr` | 開いた PR がない。公開記録がなければ `publish`、あれば記録の URL を人に示して判断を待つ |
| `several-prs` | 同じ branch に開いた PR が複数ある。閉じずに人の判断を待つ |
| `pulls-unreadable` `remote-unreadable` | GitHub か remote の応答を確認できない。認証、通信、返された値を確認し、原因を解消してから呼び直す |
| `push-failed` `pr-create-failed` `pr-edit-failed` | `git ls-remote` と `gh pr view` で remote の先端と PR 本文を照合する。履歴の分岐・一部だけの添付・成否不明なら再送せず人に示して止める。今回の PR に本文と添付が揃えば `published`、未反映なら `publish` |
| `media-unattached` | 添付前の本文と媒体を確認する。旧記録で `detail` に添付コマンドがあれば実行後に `published`。それ以外は公開の依頼と対象 PR を確認し、再送の判断を人に委ねる |
| `pr-mismatch` | PR と記録の差異を人に示す。確認中に他者が ready にした場合も上書き・再投稿・draft への差し戻しをしない |
| `body-changed` | 生成本文の digest が違えば `body` から確認をやり直す。公開済み本文の変更なら上書きせず人に示す |
| `publications-unreadable` | 公開記録が不足または不正で照合できない。上書きしない。人が再照合を選び、公開した commit が HEAD のままで本文の digest だけが欠けている場合は、`published` で draft と生成本文を照合し、一致した記録を追記できる |
