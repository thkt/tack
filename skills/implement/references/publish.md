# 公開の後の確認と ready への切り替え

`/implement` の Phase 3 が使う、`launch.ts publish` の後の手順。`publish` は、push、draft の PR の作成、media の添付、本文の確認、公開の記録までを済ませている。この手順は、本文を読むこと、確認の comment、CI の確認、ready への切り替えを担う。CI の成功だけで ready に切り替えない。人の承認と merge は含めない。

PR の本文は、`launch.ts` が記録から組み立てたものである。手で書き換えない。書き換えると、次に直すときに、`launch.ts` が `body-changed` で止まる。本文に足したいことは、確認の comment に書く。launch-stops.md の `media-unattached` の行が述べる添付だけが、例外である。

## 手順

1. `gh pr view <n> --json url,body` で、PR の本文を読む。本文の事実、数量、条件、範囲、否定、未確認の事項を、Issue、`launch_file` の最後の巡のレビュー、check の結果と照らす (published_body_check)。
2. 本文に節 `## Media` があれば、PR の page で、media が表示されるか再生されること、path と中身が合うことを確かめる (rendered_media_check)。page を開けない場合は、本文の HTML を読む。`gh api repos/<repository>/pulls/<n> -H "Accept: application/vnd.github.html+json" --jq .body_html` で読める。media ごとの画像か動画があることを確かめる。page では確かめていないこととして控える。
3. 確認の comment を、worktree の外の file に書く。中身は、下の表の順にする。文は、[prose.md](../../_lib/prose.md) に沿って書く。`gh pr comment <n> --body-file <file>` で投稿する。
4. Phase 1 で控えた確認のうち、公開の後に行うものを行い、結果を PR の comment に足す。worktree の file は変えない。
5. CI が終わるのを待つ。待つ道具は問わない。終わったら、`launch.ts ready --worktree "<worktree>"` を呼ぶ。`ready` は、PR の head、本文、閉じる Issue、Issue の版、check の結果を確かめてから ready に切り替え、読み戻す (mark_ready)。`ok` が true で `switched` が true なら、切り替わっている。`switched` が false なら、PR は呼ぶ前から ready で、`ready` は閉じる Issue と CI を確かめていない。そのことを人に伝える。止まったら、JSON の `reason` で [launch-stops.md](launch-stops.md) の表を引き、該当する扱いに従う。

確認の comment は、次の中身を、この順に持つ。当たるものがない行は、書かない。

| 順 | 中身 |
| --- | --- |
| 1 | 公開の前と後に確かめたことと、その結果。Issue が担当 AI に引き継いだ確認を含む |
| 2 | `run` の回数、巡の数、巡の判定、費用 |
| 3 | 本文に載っていないこと。自己レビューの必須でない指摘と、実装の session の返事のうち Issue に書いていない判断である |
| 4 | Issue と違う所、本文の不備、確かめていないこと、`run` の結果の `report` が述べること。人に確かめてほしいこととして書く。`report` の 2 つの節がどちらも `none` のときは、報告が無かったと書く。`report` の文をこの comment に写すときは、`@名前` と `#数字` をコードの書式で囲む |
| 5 | 範囲外の欠陥の起票。`publish` か `published` の出力の `filed` から、`created` と `existing` の Issue の URL と、`pending`、`unrunnable`、`failed` の指紋と理由を書く。`pending` の指紋は、Issue が作られたかを人に確かめてほしいこととして書く。レビューの文と `filed` の理由をこの comment に写すときは、`@名前` と `#数字` をコードの書式で囲む |
| 6 | 残る作業 |

## 不備の戻し先

| 不備 | 戻し先 |
| --- | --- |
| 本文の説明だけの不備 | 確認の comment に書く。本文は書き換えない |
| 成果物の不備 | SKILL.md § 既存 PR の修正 |
| 事実の不足 | 調査する。結果を、確認の comment か Issue に書く |
| 要求か権限の変更 | 人の判断。draft のまま待つ |
| CI の失敗 | draft のまま保つ。失敗した check の log から原因を調べる。成果物が原因なら、SKILL.md § 既存 PR の修正で直す。CI の環境が原因なら、人に伝える |
| 公開の結果が分からない (通信の断、割り込み) | `gh pr view` で状態を確かめるまで、やり直さない |
| 他の人による、予期しない状態の変更 | 対象、変更の中身、権限を確かめてから対応する |
