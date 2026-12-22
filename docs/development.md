# tack の開発と検証

[利用手順](../README.md)に戻る。以下は特記がない限り tack 直下で実行する。

- [開発環境](#rein-で検査する)と[日常の検査](#bun-で整形検査する)
- [コミットの隔離検証](#コミットを比較する)と[独立テストの比較](#独立テストと実装側のテストを比較する)
- [Rein の更新](#rein-の更新を比較する)と[任意の hook](setup.md#コミット前後の-hook-を登録する)
- [検証の選び方](#変更に合わせて検証を選ぶ)、[利用量](#利用量の集計を検証する)、[状態遷移](#状態遷移の検証)
- [検証した改善の別件化](#検証した改善を別件にする)

## Rein で検査する

tack は共有 CLI を置く Home Repo で、`rein/` は [Rein](https://github.com/thkt/rein) の submodule である。ローカルと CI は tack が記録した同じコミットを使う。検査対象の repo がテスト、依存、`.rein.json` と検査記録 `.rein-records/` を持つ。tack 自身も検査対象になる。

Git 2.36 以上と Node.js、npm を用意し、clone した tack のルートで次を実行する。別 worktree を作ったときも、そのルートで初期化する。既存の checkout は移動せず、各 worktree で依存を個別に入れる。

```sh
git submodule update --init -- rein
version=$(node -p "require('./package.json').packageManager")
bun_path=$(npm exec --yes --package="$version" -- sh -c 'command -v bun')
export PATH="$(dirname "$bun_path"):$PATH"
bun --revision
bun install --frozen-lockfile
bun run check:classification --json
REIN_FULL=1 bun run check:feedback
bun run check
```

開発と再発防止の lint 検証では、`bun --revision` が `1.5.0+9749a871a` を返すことを確認する。新しいシェルでは上の `version=` から `bun --revision` までを再実行する。ネットワークを使えない環境で依存を入れ直す場合は、同じ環境で事前に `bun pm fetch` を実行し、`bun install --offline --frozen-lockfile` を使う。隔離検証では毎回キャッシュを分ける。

## Bun で整形・検査する

`bun run check:static` は `bin`、`hooks`、`proofs`、`skills` の整形を検査し、型情報付きの lint で警告もエラーとして扱い、最後に型を検査する。CI の `bun run check` は毎回全体を型検査する。`bun run check:feedback` は型検査だけを増分実行し、次回のために `tsconfig.bun-check.tsbuildinfo` を保存する。`bun check --no-script` の `--no-script` は同名の `check` スクリプトの再帰呼び出しを防ぐ。

共有コードは Bun と Node.js の両方で動かす。構文の `target` は `ESNext` のまま、標準 API の型は `ES2026` に揃える。たとえば Bun 1.5 の `Promise.allKeyed` は Node.js 26.15.1 にはないため、型検査で検出する。

| 目的 | コマンド |
| --- | --- |
| 対象全体を整形する | `bun run format` |
| 書き換えずに確認する | `bun run format:check` |
| HEAD との差分に絞って整形を確認する | `bun run format:check --changed=HEAD` |
| HEAD との差分またはステージしたファイルを lint する | `bun run lint:changed` または `bun run lint:staged` |
| tack の対象だけで lint 規則の有効状況を調べる | `bun run lint --doctor` |
| 型検査だけを増分実行する | `bun run typecheck -i` |
| テストの実行時間を再計測し、並列実行の順序を更新する | `bun run test --update-timings` |

作業中は `bun run check:feedback` で関連テストを実行する。選択理由は `bun run check:affected --explain` で確認できる。別の repo から検査記録をコピーしない。

実装の合流と最終検査の時間・回数・成否は対象のルートで `bun /path/to/tack/skills/implement/scripts/launch.ts resume <worktree> --inspect local` を実行して確認する。

別の対象を検査する例を示す。`../project` は Rein を設定済みの package への相対パスに置き換え、対象側の手順で依存を入れておく。`src/example.ts` は対象 package 内の検査したいファイルに置き換える。

```sh
target=../project
git -C "$target" rev-parse --show-toplevel
bun run rein --repo "$target" classification --json
REIN_FULL=1 bun run rein --repo "$target" affected
bun run rein --repo "$target" mutation src/example.ts
```

### 版が合わないとき

`./bin/rein --doctor` で固定 SHA、実行パス、Bun の revision を調べる。未初期化や版違いなら `git -C rein status` で変更を確認し、必要な変更を退避してから初期化をやり直す。Bun の版が違えば固定版を PATH の先頭に置いてホストを再起動する。

PATH 上の別の Rein を避けるため、子の検査にも `bun run rein --repo` を使う。このコマンドは移動先でも Bun の版を照合する。`--hook` は tack 直下だけで照合する。子の `check:feedback` ではバージョン管理設定によって別の Bun が使われることがある。

## コミットを比較する

Git と Bun を PATH に置き、対象 repo で同じ検査を版ごとに実行する。例の /path/to/tack は clone の絶対パスに置き換える。

```sh
/path/to/tack/bin/tack-verify.ts HEAD~1 -- bun test ./tests/example.test.ts > old.log 2>&1
/path/to/tack/bin/tack-verify.ts HEAD -- bun test ./tests/example.test.ts > fix.log 2>&1
```

元の依存を親ディレクトリから読み込むのを防ぐため、TMPDIR の実体が対象 repo のルートまたはその配下なら準備前に停止する。TMPDIR 自身またはその祖先に node_modules がある場合も停止する。共有の依存を探索しない repo 外のディレクトリを指定する。

各回で指定コミットだけを取得し、submodule を初期化する。相対 URL の基準には元の origin を使い、未設定なら元の repo を使う。upstream だけを設定していても相対 URL の解決には使わない。コピーには比較元のブランチや履歴がないため、比較元を必要とする rein affected が実行できない場合がある。ルートの bun.lock なら Bun、package-lock.json なら npm で install script を無効にして依存を準備する。どちらもなければインストールを省く。Bun のキャッシュも実行ごとに分けるため、依存の再取得にネットワークが必要な場合がある。作業中の差分は含めない。信頼する版とコマンドに限って使う。外部への書き込みを制限する sandbox ではない。

検査の終了コードを返し、失敗時と INT・TERM・HUP での中断時も今回のコピーとその中の変更を削除する。保存する差分やログはコピー外に出す。中断時は実行中のプロセスグループに同じシグナルを送り、先頭のコマンドが終了した後もグループの後処理を待つ。中断から 3 秒後に残るグループは強制終了する。中断時に ps で追跡できた別グループの子孫にも同じシグナルを送る。取得できなかった子孫や、すでに親から切り離されたプロセスの停止は検査コマンドに委ねる。親が強制終了（KILL）された場合や電源断では後処理を実行できず、子やコピーが残り得る。書き込み権限のないディレクトリなどで削除に失敗するとエラーで終了する。

## 実装の最終検査

隔離検査の導入前に合格した記録は、同じ tree を再開したときに再検査する。以前の公開確認値を使わず、再開後に表示される引数を確認する。

対象を `repos/` に置くと tack の依存が親から見える。最終検査では対象の `check:feedback` が成功した後、同じ tree を一時コミットにして [隔離検証](#コミットを比較する) でも実行する。隔離側だけに `REIN_BASE=HEAD` と `REIN_FULL=1` を指定する。履歴のないコピーでも比較元を解決でき、差分の有無にかかわらず Rein の全 quality を実行する。開発側の比較元は変更しない。失敗した場合はコミットせず、`last_check.stage` が `isolated` なら `development` と `log_tail` で開発側の成功と隔離側の失敗を確認できる。依存の再取得や履歴を必要とする独自の検査は失敗することがある。lockfile や検査スクリプトがなく検査を省略した場合は、隔離検査済みとは扱わない。

## 独立テストと実装側のテストを比較する

明示依頼時に対象のルートで実行する。`launch.json` の `base`、合流後の tree を示す `integration.tree`、`verification.paths` の順に渡す。SHA は省略しない。実装記録は更新しない。

```sh
bun /path/to/tack/skills/implement/scripts/compare-tests.ts "$base" "$tree" "$test_path"
```

両担当が変更したテストのうち、同じ変更モジュールを相対パスで直接読み込む組を一時 clone で比較する。対象は Rein の quality に含まれるテスト。出力の `tree` を確認し、故障ごとに `independent`（独立側）、`implementation`（実装側）、`combined`（併用）の結果を比べる。未検査の理由は `skipped` にある。旧 `summary.test_comparison` は当時の tree の結果。結果の一致や未確認を理由にテストを自動削除しない。

## Rein の更新を比較する

更新元は tack の HEAD にある gitlink、更新先は確認済みの Rein の 40 桁のコミット SHA で指定する。新規 clone、worktree、CI とも上の初期化手順を使う。比較には Git、Bun、Rein と依存の取得権限が必要になる。指定版のコードを実行するため、信頼できる版だけを指定する。

```sh
bun run update:rein "$sha"
```

一時 clone ごとに固定版の CLI を使い、tack の分類と、同じ検査用 repo での関連テスト選択・変異結果を SHA とともに出力する。この更新コマンドで比較するのは CLI の classification、affected、mutation である。公開関数 `verifyMutation` を使う明示実行の比較は `bun test ./skills/implement/tests/compare-tests.test.ts` で確認する。value.ts の変更で value.test.ts のみが選ばれ、境界条件の変異がすべて検出されることを確認する。取得失敗・検査失敗・結果の不一致で停止する。手元の変更や検査記録は比較に含めない。

Draft PR を作るときだけ、thkt/tack の最新 main を checkout し、Git の作成者情報と gh の認証を設定して `bun run update:rein "$sha" --draft` を実行する。比較が通ると gitlink だけを push する。更新前後の SHA が同じ組の PR は終了済みも含めて再作成しない。push 後に作成が失敗した場合は同じコマンドで再試行できる。自動マージや push を起点にした更新は行わない。

更新後は PR 本文の更新前 SHA を指定して逆方向に比較できる。復旧にも同じ `--draft` 手順を使う。互換性検査自体が動かない場合は gitlink の更新コミットを新規ブランチで revert し、上の初期化と検査を再実行する。

## 変更に合わせて検証を選ぶ

変更で壊れ得る性質に合わせて選ぶ。例えば、再開後の二重計上を直すなら、再現例を bun test に残し、複数の通知と再開の組み合わせを fast-check で調べる。5つすべてに同じ例を書く必要はない。

| 確かめたいこと | 道具と実行方法 |
| --- | --- |
| 具体的な不具合が再発しないか。Git、ファイル、子プロセスを含めて期待どおり動くか | bun test。対象ファイルを指定して `bun test`、全体は `bun run test` |
| 入力の長さや値が変わっても実装が性質を守るか | fast-check。[入力を生成するテスト](../skills/implement/tests/launch-invariants.test.ts)を bun test で実行し、失敗時は縮小した反例を調べる |
| 判定規則が仮定を満たすすべての入力で成り立つか | Lean。`bun run check:proofs` で証明を検査し、判定表を実装と照合する |
| 操作の順序や競合で違反が起きないか | TLA-ts。`bun run check:tla` で有限モデルの到達状態を網羅する |
| 条件の反転や境界値のずれをテストが検出できるか | mutator。`bun run mutation skills/implement/scripts/usage.ts` のように対象を指定し、Rein を通じて検出できなかった変異を調べる |

## 利用量の集計を検証する

[利用量のテスト](../skills/implement/tests/launch-codex.test.ts) は fast-check で5セッションの累積値（0〜10）、レビュー開始、読み取りの再起動を組み合わせる。最初のレビュー前は `null`、以後は各セッションの最大値の合計から初回レビュー直前の合計を引いた値を期待する。通知ごとに差分読み取りと全履歴の再集計を照合する。

```sh
bun test ./skills/implement/tests/launch-codex.test.ts --test-name-pattern 'review totals'
```

seed 144 で64手の操作列を64本生成する。再起動時は履歴を残して読み取り関数を作り直す。失敗時は反例と失敗した手を確認する。履歴の編集・切り詰めは固定例で検査する。

生成した操作列の外にも、次の2つの保証がある。いずれもモデルの保証で、実装との照合範囲は限られる。

- [Lean](../proofs/Launch.lean) は任意の長さの自然数列で、増分の合計と初期値の和が初期値を含む最大値に一致することを証明する。実装の差分計算とは0〜3の3入力、全64通りで照合する。
- [TLA-ts](../proofs/tla/usage.tla.ts) は2セッションに0〜2が届く全到達状態で、再送や逆順でも合計が各セッションの最大値の和と一致することを検査する。実装には両セッションに同じ2値を送る9通りを使う。

## 状態遷移の検証

Node.js 26 と Bun を用意し、`bun install --frozen-lockfile` の後に `bun run check:tla` を実行する。TLA-ts は Node.js で実行し、Bun でモデルの判定と実装の戻り値を照合する。

| モデル | 検査すること |
| --- | --- |
| [steps](../proofs/tla/steps.tla.ts) | 1回の自動実行が20手を超えず、同じ操作を連続で呼ばない。 |
| [resume](../proofs/tla/resume.tla.ts) | 現在の tree が承認済みで、独立テストの合流と撮影がないときの完了・再試行・停止を、隔離検査の有無を含む256通りで調べる。 |
| [holder](../proofs/tla/holder.tla.ts) | PID 記録前の中断、PID の再利用、親の終了、子孫の残存、タイムアウトと別の実行の競合を調べる。 |
| [commit](../proofs/tla/commit.tla.ts) | フックがステージ内容を変えたときや、元の HEAD が変わったときに候補の commit を反映しない。 |
| [delivery](../proofs/tla/delivery.tla.ts) | 作成済み PR の応答喪失、取り込み先の変更、PR の終了、CI 後の push で二重作成や誤った成功報告をしない。 |
| [review](../proofs/tla/review.tla.ts) | Issue の内容が元に戻っても合意の世代を区別する。テストの欠落、未解決の指摘、古い撮影結果、合流記録の不備があると完了しない。 |
| [session](../proofs/tla/session.tla.ts) | 二つの worktree の再開記録と実装・独立レビューのセッションを区別する。 |
| [usage](../proofs/tla/usage.tla.ts) | 二つのセッションから届く累積出力を、重複や逆順でも一度だけ加算する。 |
| [recovery](../proofs/tla/recovery.tla.ts) | 撮影待ちや中断を挟んでも公開禁止・チェック必須の指定と、記録済みの再考回数を保持する。応答の記録前に中断した処理は再開できる。 |

検証の分担は次のとおり。

- `bun run check:tla` は上の9モデルで操作の順序を探索する。[照合スクリプト](../proofs/verify-tla.ts) はセッション ID を含む再開判定、独立レビューの担当、複数セッションの利用量を実装と照合する。
- `bun run check:proofs` は elan と Lean 4.36.0 で証明と判定表を検査する。[照合スクリプト](../proofs/verify-launch.ts) と[不変条件テスト](../skills/implement/tests/launch-invariants.test.ts) は、合流・撮影結果の再利用・レビュー・手数制限について、実装を各入力で一度だけ呼び、Lean の期待値と TLA-ts の判定規則の両方に照らす。再考済みなら再考を指示しないことは Lean の証明と全16通りの判定で確認する。
- 両方を変更したときや [共通の判定規則](../proofs/tla/rules.ts) を変えたときは両コマンドを実行する。CI の proofs ジョブは Lean と TLA-ts、check ジョブは利用量のテストを含む通常の検査を実行する。

OS や Git の操作は有限個の状態に抽象化し、実際のプロセスと一時リポジトリを使う回帰テストで補う。タイムアウト時は `ps` で追える子孫を対象にする。PID の再利用を確認できない場合は実行中として扱う。

Git フックは一時的な detached HEAD で実行する。検査済みの tree と一致する場合だけ、元の HEAD を指定して `git update-ref` する。PR の検査は、作成済みの open PR が次の一覧に現れることを前提にする。ready への切り替えと HEAD の照合は別操作なので、変更を検出するまで一時的に ready になることがある。同じ PR と確認できた場合は draft に戻し、復旧を確認できなければ停止して人に確認を求める。

不変条件に違反すると、ログに初期状態からの操作と反例が出る。実装との照合に失敗した場合は、表示された入力で [判定規則](../proofs/tla/rules.ts) と [実装](../skills/implement/scripts/rounds.ts) を確認する。

[Boundaries.lean](../proofs/Boundaries.lean) は所有者の交代後に古い通知で解放しないことや、HEAD を読み取れないときに処理を止めることなどを証明する。全定理に対応する実装の判定表はない。例えば所有権の検査では、読み取れない記録が複数あるときに最小の PID で停止することを実装で別途検査する。

## 検証した改善を別件にする

通常の PR 公開は別件を作らない。選ばれた調査や提案は、発生条件・影響・範囲・根拠を添えて [`/scoping`](../skills/scoping/SKILL.md) で重複と公開許可を確認する。送信済み・結果不明の案件を別経路で起票しない。

検証済みの改善を Issue と Draft で公開する場合や、既存の別件計画を再開する場合は、対象リポジトリのルートで `bun /path/to/tack/skills/implement/scripts/follow-up.ts plan.json` を実行すると、送信前の本文、対象、権限、digest を確認できる。計画と測定結果は作業ツリーの外に置く。

共通項目は `repository`（owner/repo）、`source`（親 Issue 番号）、発生条件 `trigger`、影響 `impact`、対象 `scope`、公開できる根拠 `evidence`。公開文は各1行で、保留事項や見送り理由を含めない。改善には既定ブランチ先端のコミット `base` と検証後の Git tree `tree` も指定する。

- `kind: design` は Repair 開始時に `TACK_SEPARATE` に候補のキーを順にカンマで区切って指定した一組を扱う。両レビューが認めた `separate` の巡 `round` と独立して検証・取り消しできる利点 `benefit` を指定する。元の作業場所で再レビューまで終え、既定ブランチが改善直前と同じ内容になってから公開する。親 Issue が閉じている場合は、題と本文が合意時のままで、記録済みの親 PR が既定ブランチにマージされてその Issue を閉じたことを最新の履歴で確認する。
- `kind: rule` は [明示依頼時の再発調査](../skills/implement/recurrence.md) に従う。原因と修正の対応、診断範囲、既存規則との比較は担当が確認する。同じリポジトリの親 launch と別 worktree での verify の実測記録が必要。静的検査の集計と判定には固定版の `count` と `diagnose` を使う。行動規則は Codex の既存の AGENTS.md を対象に、同じ入力への判定を比較する。いずれも候補の変更が1ファイルに閉じる場合だけ扱う。
- `kind: tests` は [Evidence の形式](../skills/implement/scripts/follow-up.ts) で `verified` に改善前後の tree、テスト、モジュール、検査記録を渡す。通常変異は rein の同じ鍵の検証記録を使う。追加故障は各版で `bun /path/to/tack/skills/implement/scripts/follow-up.ts inspect /path/to/tack/rein/bin/rein fault.json` を実行し、全関連テストの出力を同じ順で `initial` と `final` に入れる。最終版で既存の検出を維持した事実を `retained: true`、feedback が通った tree を `feedback` に記す。この2点と観測範囲の十分性は提供者が確認する。
- 既存の `kind: investigation` を再開する場合は既存不具合、外部依存、大規模変更、仕様未確定の順に `category` を `existing`、`dependency`、`large`、`uncertain` から選び、選択肢を `options` に記す。公開範囲が不明なら手元に留める。

公開には同じコマンドの plan ファイル名の後に、許可した範囲（調査は `issue`、改善は `issue+draft`）と確認した digest を渡す。GitHub 上の既存案件は本文の Trigger、Impact、Scope の3行で照合する。自由文の別表現は事前に確認する。中断時は同じ Git リポジトリで同じ引数を再実行する。送信記録があるのに結果を確認できない場合は再送せず、GitHub と Git 共通ディレクトリの `tack-follow-ups` を照合する。
