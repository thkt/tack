---
name: sweep
description: repo 全体か指定ディレクトリを 1 観点で総点検し、確実なものを直して残りを file:line で返す。sweep、codebase scan の依頼で使う。
---

# /sweep

## 入力

観点の名前は `async`、`state`、`modules`、`defense`、`dead`、`tests`、`suppressions`、`races` から毎回 1 つ。未指定なら利用者に選んでもらう。パスがあればその配下だけ、なければ repo 全体を見る。

## 観点

| 観点 | 探すもの | 直し方・一覧に書くこと |
| --- | --- | --- |
| `async` | ホットパスで直列に待つ独立した await | 並行に実行する。順序に意味があれば一覧へ |
| `state` | 真偽値に散らばる暗黙の状態機械 | 状態と遷移を型で表す。矛盾する遷移は一覧へ |
| `modules` | インターフェースが広く実装が薄いモジュール、消しても何も失わないもの、呼び出し側に漏れた特殊ケース・順序・検証・導出値 | 消すと呼び出し側が複雑になるものは残し、何も失わないものは統合して消す。特殊ケースや検証はその概念を持つ 1 つのモジュールに集める。内部で導ける引数、全呼び出し元で同じ引数、未使用の引数を削る。全呼び出し元を 1 通りの呼び方に移し、古い経路を消す |
| `defense` | 内部の再検証、不要な try/catch、単発の helper、まれな事態への防御 | 外部値を受け持つ境界で 1 回だけ検証し、内部には型付きで渡す |
| `dead` | 未使用コード、不要な互換処理、コードと矛盾する資料 | 削除するか、資料をコードに合わせる |
| `tests` | 構造に依存するテスト、モジュールの mock、ロジックを含むテスト、振る舞いを確かめないテスト | 実物の依存と公開 API で利用者に見える振る舞いを確かめる。削除は、同じ条件で同じ結果を確かめるテストが残り、失敗時の振る舞いも含めて、対象をわざと壊すと残すテストが落ちることを確かめた場合だけ |
| `suppressions` | 同じ規則を 2 か所以上で抑える lint・型検査の指示。型の拒否を試す `@ts-expect-error` は除く | 直さない。規則別に file:line を列挙し、規則名がなければ抑制対象の行を読んで原因別にまとめる。各項目に型宣言・lint 設定・関数のどれか 1 か所で直す案を書く。規則の無効化やファイル除外は提案せず、ほかに手がなければそう書く |
| `races` | await をまたぐ共有状態の読み書き。待つ前の値に基づく書き込みや、処理中の変更を確かめない完了時の上書き | 直さない。各項目に、呼び出し側が期待するどの振る舞いが破れるかと、それを起こすイベントの順序を書く |

## 修正の条件

全候補の頻度と深刻さを各 1〜10 で採点する。積が5以上で振る舞いを保てるものだけ直す。それ以外と、表で修正を除いたもの、公開 API や保存済みのデータに触れるものは一覧へ。防御の追加も見送り、失敗の形・確率・増える複雑さを一覧に書く。

## 手順

`scripts/publish.ts` はこの文書から見た絶対パスで呼ぶ。

1. 元の repo で `scripts/publish.ts inspect` を実行する。`excluded` の各 `path` は対象から外し、理由（`index` は通常の Git 状態、`head` は HEAD との内容差、`flag` は変更を隠し得る設定）を控える。検査に失敗したら修正も公開もしない。
2. 対象の全ファイルを選んだ観点で調べる。広い範囲は Explore の subagent に分ける。
3. 「修正の条件」で候補を振り分ける。
4. 直す候補がなければ worktree を作らない。候補があれば、最初の修正の前に元の repo で `scripts/publish.ts start BRANCH` を実行する。返された repo が依頼先で、HEAD が origin の既定ブランチの先端（BASE）に一致することを確かめる。不明・不一致なら直さずに止める。
   - TARGET、BASE と start が返した branch を控え、返された絶対パスに移動する。修正前の検査から公開まで専用 worktree だけで行う。元の対象を repo 相対パスで対応させ、候補を確認し直す。
   - 対象 repo の手順で依存関係を用意する。元の index、未 commit の変更、秘密はコピーしない。準備後に `scripts/publish.ts inspect BRANCH BASE` を、控えた実際の branch 名と BASE で実行する。準備や検査に失敗した場合や、`excluded` に意図しない変更があれば、修正も公開もしない。
   - `scripts/publish.ts check TARGET BASE -- COMMAND...` で修正前を検査する。COMMAND... は対象 repo の `check:feedback`、なければテストのコマンドと引数。失敗したら何も直さず、理由と全候補を一覧に回す。
   - 候補ごとに何を改善し、何を保つかを決める。1 つ直すたびに `scripts/publish.ts check TARGET BASE FILE... -- COMMAND...` にここまでに直した全ファイルと同じ検査を渡す。`command-failed` なら自分のその修正だけを戻して一覧に回す。他の失敗は戻さずに止める。成功しても、同じ条件で改善と振る舞いの維持を確認できなければその修正を戻して一覧に回す。例えば並行化なら待ち時間と処理順を比べる。
5. 全候補を「直したもの」と「一覧」に分け、除外したファイルを「見なかったもの」にまとめる。
6. 直したものが 0 件なら、公開せずに出力を返して終える。
7. 1 件以上なら [scripts/publish.ts](scripts/publish.ts) で新しい draft PR を作り、手元の出力と PR の URL を返す。

script の場所はこの文書からの相対パス。対象 repo 内で実行し、引数のパスは cwd を基準にする。停止したら自動で再送せず、理由、到達段階、判明した worktree・branch・commit・URL と残った変更を利用者に示す。人の変更や hook の副作用は戻さない。

成功・停止・修正 0 件のいずれでも、作成した worktree と branch は残し、絶対パスと実際のブランチ名を報告する。元の作業ツリーに修正を反映しない。公開成功時に `remoteBranch` があれば、専用 worktree の `branch` と PR の `remoteBranch` を区別して示す。

## 出力

| 節 | 中身 |
| --- | --- |
| 直したもの | file:line、何を直したか、修正前後の違い、実行した検査とその結果 |
| 一覧 | file:line、問題、頻度 × 深刻さ、直さなかった理由。観点ごとの指定も含める |
| 見なかったもの | 対象から外したファイルと、その理由 |

## 公開の値

| 値 | 中身 |
| --- | --- |
| branch | `refactor/sweep-<観点>` を BRANCH として渡す。使用中なら script が連番を付ける |
| 件名 | `[Chore] <題>`。題は観点の名前と直した件数。`~/.claude/settings.json` の `language` で書き、未設定なら英語で書く |
| 本文 | 手元の 3 節と分け、修正内容、実行した検査と結果、結果の解釈に必要な制約だけを書く |
| FILE... | 自分が直したファイルだけ。追加・削除を含め、改名は旧パスと新パスを両方指定する |

- 最終状態で `check` が成功したときだけ、返された `tree` を TREE として使う。最後の検査後に修正を戻した場合も検査し直す。検査ログは stderr、結果は stdout に出る。
- 件名と本文は [prose.md](../_lib/prose.md) に従う。未採用の問題、除外した人のファイル名と理由、未確認の提案は転記しない。伏せると結果を誤認させる場合は公開せず、利用者に示す。
- 本文を repo 外の BODY_FILE に書く。担当 AI が件名と本文の全文を確認し、確認した本文の SHA-256 を BODY_DIGEST として `scripts/publish.ts publish TARGET BASE TREE SUBJECT BODY_FILE BODY_DIGEST FILE...` に渡す。

## 出典

- 出力の形：@alexalbert__ の「Fix what you're sure about and list the rest for me to review」
- `async`：@_dylanga。`state`：@steveruizok。`modules`：@veliorix と @_khrus（Ousterhout『A Philosophy of Software Design』の deepen modules and simplify interfaces、pull complexity downwards、define errors out of existence）
- `defense`：anomalyco/opencode の AGENTS.md の Style Guide
- 採点：@Voxyz_ai の頻度と深刻さの積
- `tests`：@dmokafa
- `suppressions`：cursor/plugins の pstack の `no-comments`
- `races`：AWS の Project C2 の公式解説
