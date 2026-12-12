---
name: sweep
description: コードベース全体を1つの観点で総点検し、確実なものは直し、残りは file:line の一覧で返す。コードベース全体か 1 つのディレクトリを、1 種類の問題について点検し、確実なものを直す依頼と、sweep、codebase scan の依頼で使う。
---

# /sweep - コードベースの総点検

1 回の実行で見る観点は 1 つにする。差分を観点ごとに分け、人が読める大きさに保つため。

## 入力

この skill は、観点の名前と、任意で対象のパスを受け取る。観点の名前は `async`、`state`、`modules`、`defense`、`dead`、`tests`、`suppressions`、`races` のどれかである。

| 受け取るもの | 扱い |
| --- | --- |
| 観点の名前 | その観点で、repo のルートから点検する |
| 観点の名前とパス | その観点で、パスの下だけを点検する |
| 空 | 利用者に確認し、観点を1つ選ばせる |

## 観点

| 観点 | 探すもの | 直し方 |
| --- | --- | --- |
| `async` | ホットパスで、互いに依存しない await を順に待っている箇所 | 並行に実行する。順序に意味がある箇所は直さず、一覧に回す |
| `state` | フラグや真偽値に散らばった、暗黙の状態機械 | 状態と遷移を明示した型にする。矛盾する遷移は直さず、一覧に回す |
| `modules` | 浅いモジュール：インターフェースが広く、中身が薄いもの。消しても何も失われないモジュール。呼び出し側が知っている特殊ケース、順序の規則、検証、導出した値。モジュール自身が導ける引数、全呼び出し元が同じ値を渡す引数、誰も読まない引数 | Ousterhout の原則（deepen modules and simplify interfaces、pull complexity downwards、define errors out of existence）で直す。消すと複雑さが呼び出し側に戻るモジュールは残し、何も失われないものは統合して消す。1つの概念は、それを持つ1つのモジュールに置き、特殊ケースや検証をその中へ引き込む。引数を削り、呼び方を1通りにする。全呼び出し元を新しい形に移し、古い経路は残さず消す |
| `defense` | 境界の内側での再検証、不要な try/catch、1回しか使わない helper、起きそうにないケースへの防御 | 外部の値は、それを持つ境界で1回だけ検証する。内側には型の付いた値を渡す |
| `dead` | 使われていないコード、不要になった後方互換のコード、コードと矛盾する資料 | 消すか、資料をコードに合わせる。外部に公開した API と保存済みのデータの形式は直さず、一覧に回す |
| `tests` | 構造に結合したテスト、モジュールの mock、ロジックを持つテスト、振る舞いを確かめないテスト | 公開 API を通して、利用者から見える振る舞いを確かめる形に直す。mock の代わりに実物の依存を使う。消すのは、そのテストが守る関数を別のテストも呼んでいるときだけ |
| `suppressions` | 同じ規則を 2 か所以上で抑えている、lint と型検査の抑制の指示。`oxlint-disable`、`eslint-disable`、`biome-ignore`、`@ts-ignore` がその例で、これらに限らない。型が拒むことを確かめるために置いた `@ts-expect-error` は、対象にしない | 直さない。頻度 × 深刻さは付けるが、すべて一覧に回す。指示が名指しする規則ごとに 1 項目にまとめ、file:line を並べる。規則を名指ししない指示は、抑えている行を読み、原因が同じものをまとめる。項目ごとに、型の宣言、lint の設定、関数のどれか 1 か所で直す案を書く。規則を切る案と、ファイルを検査から外す案は書かない。それしか無ければ、そう書く |
| `races` | await をまたいで共有の状態を読み書きする箇所。await の前に読んだ値を前提に、await の後で書く箇所。操作が完了したときに、その操作の開始から完了までに起きた変更を確かめずに状態を書く箇所 | 直さない。頻度 × 深刻さは付けるが、すべて一覧に回す。項目ごとに、呼び出す側が見るはずの振る舞いのうち何が破れるかと、それを破る event の順序を書く |

## 直すかの判断

候補ごとに、起きる頻度と深刻さを 1〜10 で付ける。

| 条件 | 扱い |
| --- | --- |
| 頻度 × 深刻さが5以上で、振る舞いを変えずに直せる | 直す |
| 頻度 × 深刻さが5未満 | 直さず、一覧に回す |
| 直すと振る舞いが変わる。または公開 API や保存済みのデータに触れる | 直さず、一覧に回す |
| 防御を足したくなった | 足さない。失敗の形、起きる確率、増える複雑さを一覧に書く |

## 手順

`git sweep-status` を実行するときだけ、この SKILL.md から見た `scripts/` の絶対パスを PATH の先頭に置く。`scripts/git-sweep-status` は HEAD から一時 index を作り、更新日時とサイズが同じでも内容を照合する。どの検査でも警告や失敗で変更の有無を確認できなければ、修正も公開もしない。

1. `git --no-replace-objects --no-optional-locks -c core.fileMode=true -c core.symlinks=true -c core.ignoreCase=false status --porcelain -uall --ignore-submodules=none` と `git sweep-status` を実行し、両方の結果を記録する。どちらかで変更のあるファイルは改名の両端も含めて対象から外し、「見なかったもの」に入れる。元の repo のルートで `git --no-optional-locks ls-files -v -z --full-name` も実行する。NUL 区切りの各項目で、先頭が小文字（assume-unchanged）または `S`（skip-worktree）なら、変更が表示されないことがあるため、そのパスも対象から外す。「見なかったもの」に理由とともに記録する。
2. 観点の「探すもの」を、対象の全ファイルから探す。広い範囲は Explore の subagent に分ける。
3. 候補ごとに「直すかの判断」を当てる。
4. 直す候補がなければ worktree を作らない。候補があれば、最初の修正の前に元の repo で `scripts/publish.ts start BRANCH` を実行する。返された repo が依頼先で、HEAD が origin の既定ブランチの先端（BASE）に一致することを確かめる。不明・不一致なら直さずに止める。
   - TARGET、BASE と start が返した branch を控え、返された絶対パスに移動する。修正前の検査から公開まで専用 worktree だけで行う。元の対象を repo 相対パスで対応させ、候補を確認し直す。
   - 対象 repo の手順で依存関係を用意する。元の index、未 commit の変更、秘密はコピーしない。準備後に `git branch --show-current` を実行し、結果が空（detached HEAD）または控えた branch と異なる場合は、修正も公開もしない。HEAD が BASE と一致することを確認し、`git sweep-status` と `git --no-replace-objects --no-optional-locks -c core.fileMode=true -c core.symlinks=true -c core.ignoreCase=false status --porcelain -uall --ignore-submodules=none` のどちらかで意図しない変更がある場合や、準備や検査ができない場合は、修正も公開もしない。
   - 専用 worktree のルートで `git --no-optional-locks ls-files -v -z --full-name` を実行する。NUL 区切りの項目の先頭が小文字（assume-unchanged）または `S`（skip-worktree）なら、準備中の変更を見落とすおそれがあるため、修正も公開もしない。
   - 対象 repo の `check:feedback` を実行する。`check:feedback` が無い repo では、テストを実行する。この検査が落ちたら、何も直さず、すべての候補を一覧に回し、直さなかった理由に、直す前の検査が落ちたことを書く。落ちなければ、直す候補を 1 つずつ直し、そのたびに同じ検査を実行する。落ちたら、自分のその修正だけを戻して一覧に回す。
5. すべての候補が「直したもの」か「一覧」のどちらかに入ったら、出力の形で結果をまとめる。
6. 直したものが 0 件なら、公開せずに出力を返して終える。
7. 1 件以上なら [scripts/publish.ts](scripts/publish.ts) で新しい draft PR を作り、手元の出力と PR の URL を返す。

script の場所はこの文書からの相対パス。対象 repo 内で実行し、引数のパスは cwd を基準にする。停止したら自動で再送せず、理由、到達段階、判明した worktree・branch・commit・URL と残った変更を利用者に示す。人の変更や hook の副作用は戻さない。

成功・停止・修正 0 件のいずれでも、作成した worktree と branch は残し、絶対パスと実際のブランチ名を報告する。元の作業ツリーに修正を反映しない。公開成功時に `remoteBranch` があれば、専用 worktree の `branch` と PR の `remoteBranch` を区別して示す。

## 出力

| 節 | 中身 |
| --- | --- |
| 直したもの | file:line、何を直したか、実行した検査とその結果 |
| 一覧 | file:line、問題、頻度 × 深刻さ、直さなかった理由。観点の直し方が一覧に書くものを挙げていれば、それも書く |
| 見なかったもの | 対象から外したファイルと、その理由 |

## 公開の値

| 値 | 中身 |
| --- | --- |
| branch | `refactor/sweep-<観点>` を BRANCH として渡す。使用中なら script が連番を付ける |
| 件名 | `[Chore] <題>`。題は観点の名前と直した件数。`~/.claude/settings.json` の `language` で書き、未設定なら英語で書く |
| 本文 | 手元の 3 節と分け、修正内容、実行した検査と結果、結果の解釈に必要な制約だけを書く |
| FILE... | 自分が直したファイルだけ。追加・削除を含め、改名は旧パスと新パスを両方指定する |

- 最終検査の直前と直後に同じ `scripts/publish.ts tree TARGET BASE FILE...` を実行する。最後の修正後の検査を兼ねてよい。検査に通り、前後の TREE が一致したときだけ先へ進む。指定外の変更があれば送信しない。
- 件名と本文は [prose.md](../_lib/prose.md) に従う。未採用の問題、除外した人のファイル名と理由、未確認の提案は転記しない。伏せると結果を誤認させる場合は公開せず、利用者に示す。
- 本文を repo 外の BODY_FILE に書く。担当 AI が件名と本文の全文を確認し、確認した本文の SHA-256 を BODY_DIGEST として `scripts/publish.ts publish TARGET BASE TREE SUBJECT BODY_FILE BODY_DIGEST FILE...` に渡す。

## 出典

- 出力の形：@alexalbert__ の「Fix what you're sure about and list the rest for me to review」
- `async`：@_dylanga。`state`：@steveruizok。`modules`：@veliorix と @_khrus（Ousterhout『A Philosophy of Software Design』）
- `defense`：anomalyco/opencode の AGENTS.md の Style Guide
- 直すかの判断：@Voxyz_ai の頻度と深刻さの積
- `tests`：@dmokafa
- `suppressions`：cursor/plugins の pstack の `no-comments`
- `races`：AWS の Project C2 の公式解説
