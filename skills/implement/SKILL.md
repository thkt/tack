---
name: implement
description: 合意済み GitHub Issue を launch.ts で実装・検証・レビューし、draft PR の公開、CI の確認、ready への切り替えまで進める。要求整理には使わない (/scoping)。レビューのみの依頼には使わない。合意済み Issue の実装、既存 PR の修正の依頼で使う。
---

# /implement - 合意済み Issue から PR 作成

現在の repo で Issue 番号か URL を受け取る。特定できなければ人に聞く。`--no-publish` なら Phase 3 の手順 1 で止める。合意範囲内では許可を聞き直さず、要求変更が必要なら止めて `/scoping` へ戻す。調べられる事実は調べ、本人しか知らない事実や未確定の意図は早めに聞く。指示に従って確認・停止するときは、読んだ文書のパスと該当文を示し、明示条件と解釈を分ける。

担当 AI（このスキルを実行する session）は起動前の照合と受理後の公開・CI 確認・ready への切り替えを担う。`launch.ts`（この文書から見た `scripts/launch.ts`）は隔離した worktree で実装、撮影、自己・独立レビュー、修正を受理まで繰り返す。

`launch.ts` は sandbox の外で呼ぶ。中では記録の書き込みや browser・`codex exec` の起動ができない。許可されなければ中で再試行せず人に伝えて止まる。子は利用者の permission に従う。Codex と agy（`--sandbox` と `proceed-in-sandbox`）の子は sandbox 内で外部と通信せず、Codex は外で再試行しない。

## Phase 1: 起動前の照合

実装・レビューの子が Issue から読めるのは題と本文だけで、人に質問できない。次の照合で不足や矛盾があれば起動せず、該当箇所を示して `/scoping` へ戻す。

1. 合意を確認する。 `gh issue view <ref> --json number,title,body,state,url,comments` で OPEN かつ題・本文が空でないことを確認する。本文の全節とコメントを照らす。「未決事項なし」でも、未合意の項目、未解決の問い、実装者任せの判断、先送り、コメントだけの決定があれば戻す。
2. 手順の扱いを照合する。 [sufficiency.md](../scoping/references/sufficiency.md) § 対象 repo の方針が課す手順の判定を本文で確認する。合意した扱いは変えず、実行できるかを手順 3 で照合する。§ `launch.ts` が実行できない手順の扱いは、各手順につき下表の 1 つに限る。

| 本文の扱い | 確認する内容 |
| --- | --- |
| check か撮影に入れる | 追加テストは範囲に、撮影条件は必要媒体にある |
| 担当を決めて引き継ぐ | 誰がいつ行うかが明記され、指名された人か担当 AI が実行の外で行う |
| 今回の範囲から外す | 今回の作業として残っていない |

扱いの欄の追記も読む。「範囲外だが実装の session が別の道具で確認する」のように、`launch.ts`・実装の session・レビューの session のどれかへ作業を割り当てている場合は戻す。実装の session がテストを書き、担当 AI が撮影スクリプトを書くことは「check か撮影に入れる」に含む。

3. 対象 repo で `launch.ts preflight --repo .` を呼ぶ。`repository` が依頼先かを確かめる。既定ブランチで `check` が `null` で、完了条件に検査が必要なのに検査定義や lockfile の追加も合意範囲にない場合は `/scoping` へ戻す。`repo` と `base` を控える。
4. 担当 AI の確認を時期別に控える。 公開の前は Phase 3 手順 2、公開の後は手順 6 で実行し、main へ入った後の確認は手順 7 で残作業として返す。

既存 PR の修正はここから § 既存 PR の修正へ進む。

## Phase 2: 実装とレビュー

子の provider は `launch.json` の記録を優先する。異なる `--provider` は `provider-mismatch` で止まる。未記録なら次の順で決める。`implement --fresh` は記録を無視して同じ順で選び直し、記録を書き換える。

- `--provider` の指定（`claude`、`codex`、`agy`）
- 空でない `CODEX_THREAD_ID` なら `codex`、次に空でない `ANTIGRAVITY_CONVERSATION_ID` なら `agy`
- それ以外は `claude`

`launch.ts` は実装・修正の各 turn 後、worktree で検査定義と lockfile を読み直し、`check:feedback` に通った変更を commit する。直前に同じ tree で成功した検査は再利用する。検査定義か対応する lockfile がなく未解決の検査失敗もなければ検査を省く。`run` は `implement`・`repair`・`reread` の検査失敗を `continue` で直そうとする。`check-failed` で止まれば § 停止条件へ。

### 実行手順

1. `launch.ts prepare --repo "<repo>" --issue <番号> --base <base>` を呼ぶ。題の先頭の `[型]` を除いて英数字の語が 2 語未満なら `--description` に小文字の英語 2〜4 語を `-` でつないで渡す。`worktree`（`.claude/worktrees/implement-<番号>`）と `branch` を控える。既定では一時ディレクトリを消さない。利用者が `LAUNCH_SWEEP_PLACES` に掃除専用の場所を `:` 区切りで明示した場合だけ、直下の本人所有で一時名に合うディレクトリを、作成から指定時間を超えると消す。時間は既定で 24 時間。`LAUNCH_SWEEP_AGE_MS` が数字だけならそのミリ秒数を使う（0 も有効）。共有場所や使用中のものは自動で除外されない。
   - 画面を変えるか必要媒体がある場合は `--capture` を付ける。担当 AI が返された `capture_script` に `export default async function ({ browser, output }) { … }` を書く。対象 repo に撮影専用の依存・設定・画像を足さない。
   - `run` が worktree を作業ディレクトリにして、tack の Playwright で Chromium を起動する。スクリプトは必要なアプリを起動し、`await browser.newPage({ viewport: { width, height } })` で合意した操作と表示を確かめる。`await page.screenshot({ path: output + "/form.png" })` のように画像・動画を直下に保存し、自分で起動したサーバーは finally で止める。
2. `launch.ts run --worktree "<worktree>" > "<結果の file>"` を上限 2 時間で background 実行する。進捗は stderr、結果は stdout に JSON 1 行で出る。
3. 完了通知まで polling も worktree の編集もしない。
4. 終了コードと結果ファイルを次の順で確認する。

| 結果 | 次の操作 |
| --- | --- |
| 終了コード 2 | 引数エラー。stderr の使い方に合わせて直す。下の空ファイルの手順には進まない |
| 結果ファイルが空（signal・時間切れなど） | 下のコマンドで実装側の最後の返答を読む |
| `ok: false` | § 停止条件へ。`verdict` が `accepted` でも Issue 変更などで停止する。空の `steps` だけでは成否は分からない |
| `action: run`、`ok: true`、`verdict: accepted` | この場合だけ Phase 3 へ進む。`launch_file`、`rounds`、`cost_usd`（Codex・agy は `usage`）と `report` を控える |

`report` は実装側の最終返答から Issue 変更が必要な点を拾った `cannot_reach` と `better_approach`。`reply` だけなら全文から同じ内容を探す。返答がなければ `report` は null。

### 結果ファイルが空のとき

`launch.ts inspect --worktree "<worktree>"` の `latest_reply` で最後の空でない返答を読む。Issue の変更が必要なら該当箇所を人に示し、再開の判断を待つ。必要なければ実行手順 2 に戻る。記録を読めなければ § 停止条件へ。

## Phase 3: 公開

1. `launch.ts inspect --worktree "<worktree>"` から § 手元の報告をまとめる。完了条件に `check` が必要なら `review_check` を読む。`passed` はレビューした版で成功、旧記録の `before-capture` は撮影した媒体を加える前の版で成功。`null` は成功を確認できないので公開しない。最終巡の両レビューの `verified` と `implement_reply` にある Issue 未記載の判断を確認する。`--no-publish` なら worktree、branch、`launch_file`、レビュー結果、`report` と手元の報告を返して止める。公開後の CI に委ねた条件は未確認と明記する。
2. Phase 1 で引き継いだ公開前の確認を行い、結果を控える。撮影が必要なら `last_capture.output` の媒体を開く。合意した表示を確認できなければ、公開せず人に示す。受理後に worktree を編集したり、手で commit したりしない。
3. `launch.ts body --worktree "<worktree>"` で受理した内容と commit の一致を確認し、PR 本文を生成する。
4. 担当 AI が `body_file` の全文を読み、その SHA-256 が出力の `body_digest` と一致することを確かめる。違えば手順 3 からやり直す。評価、文書の参照理由、引き継ぎ、必須修正と再検証の説明まで意味を確かめる。未採用の指摘、範囲外の一致、候補、起票結果を載せない。必須修正と結果、今回の要求を満たすかの判断に必要な制約や検証の不足は残す。混入がある場合も、伏せると達成状況を誤って伝える場合も、公開せず該当箇所を人に示す。
5. 確認済みの値で `launch.ts publish --worktree "<worktree>" --body-digest "<body_digest>"` を呼び、`url` と `number` を控える。`git push` と `gh pr create` は自分では打たない。
6. [公開後の手順](references/publish.md) に従い、本文確認、確認コメント、CI 確認、ready への切り替えを行う。
7. PR の URL、確認結果、`report`、手元の報告、未確認事項、main へ入った後の確認を含む残作業を返す。merge は人が決める。

## 手元の報告

停止時も `inspect` の `unresolved` を読み、`report` と分けて人に返す。`unresolved: null` はレビュー未確認。`review_gaps` に挙がった巡・欄・指摘は未確認と伝える。欠落がなく一覧が空なら未解決なしと伝える。

- `key` は巡・出典・1 始まりの指摘番号。全巡の原文は `reviews` にある。各項目の `findings` と同じ位置の `treatments` を参照する。`kind` が `required` なら必須、`unconfirmed` なら判定不足。`unproven` は証明なし。必須修正後も `out_of_scope` の一致は別項目に残る。問題の同一性が明らかなときだけ、巡・出典・異なる観測を残してまとめる。
- 必須の指摘は再検証で修正を確認すると一覧から外れる。再検証がないか実行不能なら、両レビューがそれぞれ修正済みか撤回とした場合に外れる。実行不能を検査成功とは伝えない。
- 各項目に該当箇所、発生条件、影響、比較した版 (`base` と巡の `tree`)、各版の観測、再現方法、未確認事項を書く。不明な欄は未確認とする。テストはパスと全文、ルールは全文を載せる。各版を別に展開してからの配置、依存の準備、実行方法 (`bun test ./<path> --timeout=<ms>` または `ast-grep scan --rule <file>`) も返答に残す。
- `fails-on-both` は両版でテストが失敗、`out-of-scope` は範囲外の一致、`scope-unrunnable` は範囲判定不能を表す。旧 `preexisting`、失敗文の比較や指紋の一致から原因の同一性や発生時期を推定しない。`filed` の過去の起票記録は照会も再送もしない。`pending` は成否不明と伝え、関連する旧 URL と指紋を添える。
- 任意の指摘の採用を待たず PR の手順を終える。未選択・見送りなら外部に投稿せず、待機用の記録も作らない。採用は調査の依頼として扱い、選んだ指摘だけを再現情報と関連する旧履歴とともに `/scoping` へ渡す。採用だけでは投稿しない。

## 既存 PR の修正

このスキルで公開した PR は同じ worktree と `launch.ts` で直す。PR コメントの自動収集・自動採用はしない。

1. 選んだ指摘を `/scoping` で調査する。この PR の Issue への反映を合意し、更新を依頼された場合だけ、合意した要求、期待する結果、許可の範囲を本文に反映する。更新後の本文で Phase 1 の手順 1〜4 を再確認する。本文の差分や OPEN の状態だけで合意を判定しない。
2. `launch.ts agree --worktree "<worktree>"` を呼ぶ。`changed` が false なら、Issue が変わっていない。手順 1 に戻る。
3. PR が ready なら、修正の間は draft に戻すことを人に確かめ、`gh pr ready <n> --undo` で戻す。ready のままでは、`publish` が `pr-mismatch` で止まる。
4. Phase 2 の実行手順 2〜4 で Issue の再読、撮影、レビューをやり直す。
5. Phase 3 で、公開済み commit の上に積まれた変更を同じ PR に公開する。
6. 採用した指摘の原因と再発性を確かめ、必要な場合だけ既存のテスト・lint へつなぐ。今回の合意範囲を超える改善を、既存 PR の完了条件に加えない。

## 停止条件

終了コード 1 では stdout の JSON の `reason`、`detail`、`next`、`run` の `report`、判明した worktree・commit・URL と手元の報告を人に返す。2 は stderr の使い方に従い引数を直す。143 は signal による停止。

- 確認だけの依頼なら結果を返して止める。`--no-publish` では公開しない。
- 依頼の範囲内で `next.instruction` の条件を満たしてから `next.action` に進む。`ask` は人の判断を待ち、`report` は報告して終える。`verify` は指定された照合、`retry` は元の操作の再試行。`detail` やログのコマンドをそのまま実行しない。
- 指示や記録を読めない場合、または同じ理由で 2 回続けて止まった場合は人に示し、判断を待つ。worktree・履歴・条件・上限を自分で変えない。独断で push、PR の閉鎖、process の停止、記録の削除をしない。`implement --fresh` はレビューと撮影の記録を捨てるため、人が選んだ場合だけ使う。
