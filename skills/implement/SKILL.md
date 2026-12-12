---
name: implement
description: 合意済み GitHub Issue を launch.ts で実装・検証・レビューし、draft PR の公開、CI の確認、ready への切り替えまで進める。要求整理には使わない (/scoping)。レビューのみの依頼には使わない。合意済み Issue の実装、既存 PR の修正の依頼で使う。
---

# /implement - 合意済み Issue から PR 作成

`/scoping` が合意させた Issue を、`launch.ts` で進める。`launch.ts` は、隔離した worktree で、実装、撮影、2 つのレビュー、修理を、レビューが受理するまで回す。このスキルを実行している session を、担当 AI と呼ぶ。担当 AI は、起動の前の照合、受理された変更の commit、公開、CI の確認、ready への切り替えを担う。

この skill は、Issue 番号か URL を受け取る。`--no-publish` が付いたら、Phase 3 で、commit と公開をせずに止める。対象 Issue を特定できないときは利用者に確認する。対象 repo は現在のリポジトリ。要求の変更が要ると分かったら止め、`/scoping` へ戻す。合意済みの範囲内の作業ごとに許可を聞き直さない。

確認できる事実は調査し、ユーザーにしか分からない事実や未確定の意図は早めに質問する。指示文を理由に確認や停止が必要な場合は、実際に読んだ文書のパスと該当文を示し、明示された条件と自分の解釈を区別する。

`launch.ts` は、`scripts/launch.ts` にある。path は、この `SKILL.md` のある directory からの相対である。`launch.ts` と、worktree への `git` の commit は、sandbox の外で呼ぶ。sandbox の中では、`launch.ts` は自分の記録を書けず、撮影の browser も始まらない。Codex の sandbox の中では、`codex exec` も起動できない。`launch.ts` は、agy の子を `--sandbox` 付きで起動し、外部と通信させない。sandbox を外す許可が下りなければ、中で呼び直さずに止め、人に伝える。`launch.ts` は、stdout に 1 行の JSON を書く。止まったときの扱いは、§ 停止条件にある。

## Phase 1: 起動前の照合

1. `gh issue view <ref> --json number,title,body,state,url,comments` で Issue を取る。state が OPEN で title と body が空でないことを確認する。本文の全節とコメントから合意の記録を読む。未合意の点が残っていれば起動せず、`/scoping` へ戻す。未合意の点とは、未合意と書かれた項目、未解決の問い、実装者に委ねた判断、「実装時に確認する」のように先送りした判断を指す。未決事項の節が「なし」でも、他の節にある先送りを数える。`launch.ts` が起動する session は、人に問えない。未決の判断に当たると、修理とレビューが進まずに止まる。決定がコメントにだけあるときも `/scoping` へ戻し、本文へ反映する。対象 repo の方針が今回の変更に課す手順の判定が本文に無いときも、`/scoping` へ戻す。`launch.ts` が実行できないと判定された手順の扱いが本文に無いときも同じ。判定の基準は [sufficiency.md](../scoping/references/sufficiency.md) § 対象 repo の方針が課す手順にあり、ここでは判定し直さない。扱いは、その文書の § `launch.ts` が実行できない手順の扱いの 3 つのどれかでなければならない。check か撮影に入れる、担当を決めて引き継ぐ、今回の範囲から外す、の 3 つである。どれでもないとき、引き継ぎに担当と時期が無いとき、`launch.ts` や実装の session が後から実行するとしているときも、`/scoping` へ戻す。扱いの欄が、扱いそのもののほかに `launch.ts`・実装の session・レビューの session のどれかへ作業を割り当てているときも戻す。「実装の session は別の道具で確認する」がその例である。名前を挙げた人が実行の外で行う手順は、これにあたらない。担当 AI が、`launch.ts` の実行の外で行う手順も、これにあたらない。実装とレビューの session が読むのは、Issue の title と本文だけ。
2. `git rev-parse --show-toplevel` で対象 repo の絶対パスを決める。
3. Issue の必要媒体を [references/capture.md](references/capture.md) の表で対象 repo の状態と照合し、食い違えば起動せず `/scoping` へ戻す。対象 repo が Playwright の設定ファイルを持つかは、base の branch の `git ls-files` で確かめる。`launch.ts prepare` は、remote `origin` の URL から repository を求め、gh が返す default branch を base にする。対象 repo に、`launch.ts` のための設定ファイルは要らない。Issue の扱いが「check か撮影に入れる」の手順は、Issue の範囲か必要媒体に書かれていることを確かめ、書かれていなければ起動せず `/scoping` へ戻す。
4. Issue が担当 AI に引き継いだ確認を、本文から抜き出す。行う時期で分けて控える。時期は、公開の前、公開の後、main へ入った後である。main へ入った後の確認は、Phase 3 の最後に、残る作業としてユーザーに返す。
5. 既存 PR を直す依頼なら、この Phase を離れて § 既存 PR の修正へ回す。

## Phase 2: 実装とレビュー

`launch.ts` が起動する session が実行できるのは、利用者自身の permission の規則で許可されたコマンドだけである。Codex の子は、コマンドを sandbox の中で走らせ、network に出ず、sandbox の外でのやり直しをしない。agy の子は、`--sandbox` の flag と `proceed-in-sandbox` の設定により、コマンドを sandbox の中で走らせ、外部と通信しない。`launch.ts` は、実装と修正の session の turn が終わるたびに、対象 repo の `check:feedback` を走らせ、通った変更を commit する。対象 repo に `check:feedback` や対応する lockfile がなく、未解決の検査失敗もなければ、検査を走らせずに commit する。公開の後の CI も、変更を確かめる。

`implement`、`repair`、`reread` の検査が落ちると、`run` は `continue` で修正を試みる。`continue` の検査が落ちると、未完了の作業を引き継いだ最初の失敗でも、`run` は `check-failed` で止まる。失敗後に検査の定義や lockfile がなくなった場合も、変更を commit せず、元の検査失敗で止まる。最後の失敗に `action` がない旧記録では、`continues` の末尾が `done: false` なら判断を待つ。作業ファイルの編集や `run` の呼び直しだけでは再開しない。担当 AI は `launch.json` の `checks` の末尾の `log_tail` を人に示し、判断を待つ。検査ができなければ、検査の復旧か要求の見直しを相談する。人が再試行を選び、検査ができる状態なら、`continue` を直接呼び、検査が通ってから `run` を呼ぶ。

子を起動する CLI（provider）は、`claude`、`codex`、`agy` のどれかである。`launch.ts` は、次の表の上の行から順に当てはめて決める。

| 条件 | provider |
| --- | --- |
| worktree の `launch.json` が provider を記録している | 記録した provider。`--provider` が記録と違うと、`provider-mismatch` で止まる |
| `--provider claude`、`--provider codex`、`--provider agy` のどれかが付いている | flag の値 |
| 環境変数 `CODEX_THREAD_ID` が空でない | `codex` |
| 環境変数 `ANTIGRAVITY_CONVERSATION_ID` が空でない | `agy` |
| 上のどれにも当たらない | `claude` |

`implement --fresh` は、記録を見ずに下の 4 行で決め、記録を書き直す。

1. `launch.ts prepare --repo "<絶対パス>" --issue <番号>` を呼ぶ。Issue の題が英語の語を 2 つ以上持たない場合は、`--description <小文字の英語の 2 語から 4 語を - でつないだもの>` を足す。出力の `worktree` と `branch` を控える。worktree は、対象 repo の `.claude/worktrees/implement-<番号>` である。`prepare` は `/private/tmp` と `/private/tmp/claude/claude-<uid>` の直下から、作成から 24 時間を超えた一時ディレクトリを消す。
2. `launch.ts run --worktree "<worktree>" > "<結果の file>"` を background で呼ぶ。時間の上限は 2 時間にする。`run` は、結果の JSON を stdout に 1 行で書き、step ごとの行を stderr に書く。
3. 完了の通知を待つ。完了まで状態を polling せず、worktree を編集しない。
4. 結果の file の JSON を読む。`action` が `run` で、`ok` が true で、`verdict` が `accepted` なら、Phase 3 へ進む。`rounds`、`cost_usd`、`report` を控えておく。`report` は、実装の session の最後の返事から `launch.ts` が抜き出した報告である。Issue を書き換えないと解決しないことを、`cannot_reach` と `better_approach` に持つ。`reply` だけを持つときは、2 つの見出しを読み取れなかった。その全文から、同じ種類の記述を探す。Codex か agy の子のときは、`cost_usd` の代わりに `usage` を控える。file が空の場合は、`run` が signal か時間切れで止まっている。`jq -r '[.implement, .repairs[]?, .rereads[]?, .continues[]?] | map(select((.reply // "") != "")) | max_by(.at) | .reply // empty' "$(git -C "<worktree>" rev-parse --path-format=absolute --git-path agent-gate/launch.json)"` で、実装の session の最後の返事を読む。Issue を書き換えないと解決しないという記述があれば、呼び直さずに、その記述をユーザーに返す。呼び直すかは人が決める。無ければ、手順 2 から呼び直す。他の場合は、§ 停止条件で扱う。

## Phase 3: commit と公開

1. `jq '{base, reviews, filed}' "<launch_file>"` で全巡の記録を読み、§ 手元の報告に沿って未解決の指摘を整理する。最後の巡の `self` と `independent` の `verified` も確認する。`jq -r '.implement.reply' "<launch_file>"` から Issue に書いていない判断を抜き出す。`--no-publish` のときは、commit せずに、worktree、branch、`launch_file`、レビューの結果、`report` と手元の報告を返して終わる。
2. Phase 1 の手順 4 で控えた確認のうち、公開の前に行うものを行う。worktree の file は変えない。結果を控える。
3. `git -C "<worktree>" status --porcelain` を呼ぶ。何も出なければ、実装と修正の session が commit を済ませている。commit を打たずに 4 へ進む。何か出たときだけ、`git -C "<worktree>" add -A` を呼ぶ。続けて、`git -C "<worktree>" rev-parse HEAD` の出力を、`jq -r '.publications[-1].commit // .base' "<launch_file>"` の出力と比べる。同じなら `git -C "<worktree>" commit -m "<Issue の題> (#<番号>)"` を呼ぶ。違えば `git -C "<worktree>" commit --amend --no-edit` を呼ぶ。`-C` を付けないと、対象 repo の checkout に commit する。`add -A` は、Phase 2 でレビューが受理した tree と同じ file を stage する。file を変えない。
4. commit 後に `launch.ts body --worktree "<worktree>"` を呼ぶ。担当 AI が `body_file` の全文を読み、その SHA-256 が出力の `body_digest` と一致することを確かめる。違えば手順 4 からやり直す。評価、文書の参照理由、引き継ぎ、必須修正と再検証の説明まで意味を確かめる。未採用の指摘、範囲外の一致、候補、起票結果を載せない。必須修正と結果、今回の要求を満たすかの判断に必要な制約や検証の不足は残す。混入がある場合も、伏せると達成状況を誤って伝える場合も、公開せず該当箇所を人に示す。
5. 確認した出力の `body_digest` で `launch.ts publish --worktree "<worktree>" --body-digest "<body_digest>"` を呼ぶ。出力の `url` と `number` を控える。`publish` は、push と、draft の PR の作成と、media の添付を済ませる。その後に本文を確かめ、公開を記録する。`git push` と `gh pr create` を自分では打たない。
6. [references/publish.md](references/publish.md) の手順に進む。本文を読み、確認の comment を書く。CI を確かめて、ready に切り替える。
7. PR の URL、確認した結果、`report`、手元の報告、確かめていないこと、残る作業をユーザーに返す。残る作業は、main へ入った後に行う確認を含む。PR の本文が、Playwright の設定ファイルが無いので撮影していないと述べる場合は、撮影していないことと、Playwright を入れれば撮影されることも伝える。merge は人が決める。

## 手元の報告

担当 AI は worktree を消す前に、既存の `launch.json` からユーザーへの返答にまとめる。`report` の 2 項目とは分ける。停止時も同じ。記録が欠けていれば未確認と伝え、未解決の指摘がなければその旨を伝える。

- 全巡の自己・独立レビューの `findings` と同じ順の `treatments` を読み、証明のない指摘、実行不能、範囲判定不能も拾う。`required`、`previous`、`rechecks` と照らし、修正を確認したものは除く。必須修正が済んでも、それに付随する範囲外の一致 (`out_of_scope`) は別に追う。後の巡で消えただけでは解決としない。同じ問題をまとめるときは巡、出典、異なる観測を残す。同一か分からなければ分ける。
- 各項目に該当箇所、発生条件、影響、比較した版 (`base` と巡の `tree`)、各版の観測、再現方法、未確認事項を書く。不明な欄は未確認とする。テストはパスと全文、ルールは全文を載せる。各版を別に展開してからの配置、依存の準備、実行方法 (`bun test ./<path> --timeout=<ms>` または `ast-grep scan --rule <file>`) も返答に残す。
- `fails-on-both` は両版でテストが失敗、`out-of-scope` は範囲外の一致、`scope-unrunnable` は範囲判定不能を表す。旧 `preexisting`、失敗文の比較や指紋の一致から原因の同一性や発生時期を推定しない。旧 `filed` は照会も再送もしない。`pending` は成否不明と伝え、関連する旧 URL と指紋を添える。
- 任意の指摘の採用を待たず PR の手順を終える。未選択・見送りなら外部に投稿せず、待機用の記録も作らない。採用は調査の依頼として扱い、選んだ指摘だけを再現情報と関連する旧履歴とともに `/scoping` へ渡す。採用だけでは投稿しない。

## 既存 PR の修正

このスキルが公開した PR を直すときも、同じ worktree と `launch.ts` を使う。worktree は、対象 repo の `.claude/worktrees/implement-<番号>` である。PR のコメントを自動で集めず、自動で採用しない。

1. 選んだ指摘を `/scoping` で調査する。この PR の Issue への反映を合意し、更新を依頼された場合だけ、合意した要求、期待する結果、許可の範囲を本文に反映して次へ進む。本文の差分や OPEN の状態だけで合意を判定しない。
2. `launch.ts agree --worktree "<worktree>"` を呼ぶ。`changed` が false なら、Issue が変わっていない。手順 1 に戻る。
3. PR が ready なら、修正の間は draft に戻すことを人に確かめ、`gh pr ready <n> --undo` で戻す。ready のままでは、`publish` が `pr-mismatch` で止まる。
4. Phase 2 の手順 2 から 4 を行う。`run` は、実装の session に Issue を読み直させ、撮影とレビューをやり直す。
5. Phase 3 を行う。commit は、公開した commit の上に 1 つ積む。`publish` は、新しい PR を作らず、同じ PR の本文を書き直す。
6. 採用した指摘の原因と再発性を確かめ、必要な場合だけ既存のテスト・lint へつなぐ。今回の合意範囲を超える改善を、既存 PR の完了条件に加えない。

## 停止条件

`launch.ts` が止まったら、[references/launch-stops.md](references/launch-stops.md) の表で扱いを決める。`reason` と `detail`、`run` の結果の `report`、判明している worktree・commit・URL をユーザーに返す。止まった後に、条件や上限を変えて続行しない。
