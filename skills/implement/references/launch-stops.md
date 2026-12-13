# launch.ts が止まったとき

終了コード 1 では stdout の 1 行の JSON（`ok: false`）から `reason` と必要なら `action` で表を引く。2 は引数エラーで stdout は空。stderr の使い方に合わせて直す。143 は signal による停止。

- `detail` は人に示す。記載のコマンドは該当行で指定したものだけ使う。push、PR の閉鎖、process の停止、記録の削除を独断で行わない。
- worktree を自分で編集せず、条件や上限を変えない。人が決める場合は判断を待つ。呼び直して同じ理由が 2 回続いたら人に示す。
- `implement --fresh` はレビューと撮影の記録を捨てるため、人が選んだ場合に限る。

## 呼び出し順と同時実行

| 理由 | 扱い |
| --- | --- |
| `not-prepared` | 未実行なら `prepare` を呼ぶ。`prepare` が止まった後ならその理由に従う |
| `not-implemented` `not-reviewed` `not-captured` `not-accepted` `nothing-to-repair` `nothing-to-reread` `nothing-to-continue` | 直接呼んだ操作を今は実行できない。次の操作を `run` に選ばせる |
| `already-implemented` | 実装済み。`run` を呼ぶ |
| `review-stale` `tree-changed` | レビュー後に worktree か Issue が変わった。自分が編集していないことを確かめて `run` を呼ぶ |
| `head-moved` | レビュー中の移動を `git reflog` で確認し、`detail` の元の commit と branch に戻してから `run` を呼ぶ |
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
| `base-changed` | 既定ブランチが進んだ。Phase 1 の手順 3 から撮影条件を確認し直す |
| `no-description` | Phase 2 の実行手順 1 に従い `--description` 付きで `prepare` を呼び直す |
| `branch-exists` `worktree-exists` | `.claude/worktrees/implement-<番号>` があり `run` が `not-prepared` を返さない場合だけ `run` で再開する。他は削除の可否を人が決める |
| `worktree-failed` `submodule-failed` `install-failed` | 環境か lockfile を確認する。submodule・install の失敗では worktree と branch が残る。`run` は呼ばず、削除して `prepare` し直すか人が決める |

## 実装とレビュー

| 理由 | 扱い |
| --- | --- |
| `requirements-changed` | Issue の題・本文・state の変更に人が合意済みなら `agree` の後に `run` を呼ぶ。未合意なら `/scoping` に戻す |
| `child-failed` `review-failed` | 子が結果を返さなかった。呼び直すか人が決める |
| `not-done` | 未 commit の変更があるか、積む先の上に 1 commit で積まれていない。`detail` が `continue round` で始まれば同じ tree で commit 未完了。人に示して止まる。`publishable`、`publish`、`published`、`body`、`ready` が返した場合も、人に示し、`run` を呼ばない。他は `run` で実装と commit を続ける |
| `check-failed` | 単独の `implement`・`repair`・`reread` が失敗し、まだ検査できる場合だけ `run` で `continue` に修正させる。その他は下の「検査の再開」に従う |
| `worktree-unreadable` | worktree の git の状態を読めないと人に示す |
| `disagreement` `not-converging` | 同じ指摘で進まない。`required` を人に示し、要求・範囲・権限の判断を `/scoping` で本文に反映する。本文変更後は `agree`、`run` の順に呼ぶ。変更した巡では証明付きでも `quote` があればレビュー役が判定する。空なら引き続き `launch.ts` が証明で判定し、残れば人が引き取るか `implement --fresh` で始め直す |
| `not-settling` | 同じ版の Issue で、最新を含む 3 巡以上にわたり、同じ仕様行を引用する新しい必須指摘が出た。テストが比較元でも失敗した巡と、現行版で失敗し比較元では実行できなかった巡は別々に数える。連続でなくてもよい。比較不能を失敗とみなさず、仕様行、巡、key、`required` を人に示す。自動で再開しない。要求や範囲を変えるなら `/scoping` で本文に反映してから `agree` と `run` を呼ぶ。比較不能で止まり、人が同じ要求で修正を続けると決めた場合だけ、`repair` を 1 回直接呼び、成功後に `run` で再レビューする |
| `proof-suppressed` | 前巡後の変更（`ast-grep-ignore`、`bunfig.toml` の `preload`、`.ignore` など）が証明を抑制するか人が判断する。抑制なら人が worktree で戻してから `run`。違えば続行できず、人が引き取るか `implement --fresh` で始め直す |
| `suppression-unchecked` | 前巡後の差分を読めない。人が引き取るか `implement --fresh` で始め直す |

### 検査の再開

`check-failed` で次のどれかに当たれば、`launch.ts inspect --worktree "<worktree>"` の `last_check.log_tail` を人に示し、判断を待つ。作業ファイルの編集や `run` の呼び直しでは再開しない。

- `run` または直接呼んだ `continue` が止まった。未完了の作業を引き継いだ初回や、今回の操作を示す `steps` が空のときも含む。
- 旧記録で最後の失敗に `action` がなく、`continues` の末尾が `done: false`。
- 失敗後に検査定義や lockfile が消えた。commit せず元の失敗で止まるので、`detail` にある最後の検査失敗を示し、検査の復旧か要求の見直しを相談する。

人が再試行を選び、検査を実行できる状態なら `continue` を直接呼ぶ。検査が通ってから `run` に戻る。

## 撮影

| 理由 | 扱い |
| --- | --- |
| `capture-unavailable` `capture-timeout` | `detail` と `last_capture.log_tail` を確認する。画面ファイルの変更を検出してスクリプトがなければ、担当 AI が Phase 2 手順 1 に従い `detail` のパスに書く。tack 側の Chromium も確かめて `run` を呼び直す。上限の変更は人が決める |
| `capture-failed` | `launch.ts inspect --worktree "<worktree>"` の `last_capture.log_tail` を確認する。撮影スクリプトの誤りは担当 AI が直して `run` を呼ぶ。実装の修正が進まなければ人に示す |
| `commit-failed` | 変更の commit に失敗。git の出力を人に示し、原因解消後に `run` で実装と commit をやり直す |
| `source-changed` | 撮影中に worktree か撮影スクリプトが変わった。差分を人に示し、判断を待つ |
| `invalid-capture` | 媒体が空、不正、または撮影記録と不一致。公開せず原因を調べる。原因を解消して `run` を呼ぶ。スクリプトや媒体が変わると別の場所に撮り直して再レビューする |

## 公開

`publishable` は公開可否だけを調べる任意の操作。確認だけの依頼なら結果を返して止める。公開を依頼された場合は `publish` が同じ確認を行う。毎回 Phase 3 の手順 3 から本文を読み直し、確認した `body_digest` を `--body-digest` で渡す。記録だけの `published` には渡さない。

| 理由 | 扱い |
| --- | --- |
| `commit-mismatch` | `HEAD` の tree が受理した版と違う。作業内容と履歴を変えず、`detail` を人に示して判断を待つ |
| `no-assessments` | 最終レビューに PR 本文用の項目がない。`review` を直接呼び新しい巡を記録する |
| `media-path-unsupported` | 媒体のパスに PR 本文で使えない文字がある。撮影定義を変えるか人が決める |
| `not-published` | `HEAD` の公開記録がない。`publish` を呼ぶ |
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
| `push-failed` `pr-create-failed` `pr-edit-failed` | remote の branch が分岐していれば人が直す。他は `gh pr view` と `git ls-remote` で確認してから `publish` を呼び直す |
| `media-unattached` | 添付前の本文と媒体を確認する。旧記録で `detail` に添付コマンドがあれば実行後に `published`。それ以外は公開の依頼と対象 PR を確認し、再送の判断を人に委ねる |
| `pr-mismatch` | PR と記録の差異を人に示す。`ready` の確認中に他者が切り替えた場合も、上書き、再投稿、draft への差し戻しをしない。次の対応は人が決める |
| `body-changed` | 生成本文の digest が違えば `body` から確認をやり直す。公開済み本文の変更なら上書きせず人に示す |
| `publications-unreadable` | 公開記録が不足または不正で照合できない。上書きしない。人が再照合を選び、公開した commit が HEAD のままで本文の digest だけが欠けている場合は、`published` で draft と生成本文を照合し、一致した記録を追記できる |
