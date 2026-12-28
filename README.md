# tack

tack は、アイデアや不具合の相談から、GitHub Issue の作成、実装、独立検証、レビューまでを進めるためのスキルと実行ツールです。相談だけで終えても、合意済みの Issue から始めても構いません。実装は手元で完了でき、公開を依頼した場合は 通常の PR を作成して CI を確認します。

## 誰が何をするか

| 担当 | 役割 |
| --- | --- |
| 人 | 何をもって完了とするかを決め、起票・実装・PR 公開の範囲を指定します。マージも人が決めます。 |
| Cantle | 相談の窓口です。不明点を整理し、合意と実行結果から次の操作を判断します。 |
| tack | [discovery](skills/discovery/SKILL.md) で必要に応じて課題を整理し、[scoping](skills/scoping/SKILL.md) で合意を Issue にまとめ、[implement](skills/implement/SKILL.md) で実装と独立検証を別々に進め、合流・レビュー・再開を管理します。 |
| Codex・Claude Code | 許可された端末で tack の手順を実行します。相談から直接始めることもできます。 |
| [Rein](https://github.com/thkt/rein) | 導入済みのリポジトリで、変更に関係するテストの選択や変異検査を担います。 |

## 導入と起動

Git 2.42 以上、Bun 1.5.0、シンボリックリンクを使える環境を用意します。GitHub を操作するときは `gh`、実装には `codex` または `claude` の CLI を用意し、それぞれログインを済ませてください。Claude Code で複数ターンにわたる実装の途中回答も記録するには、[2.1.353 以上](https://code.claude.com/docs/en/headless)を使ってください。

```sh
git clone https://github.com/thkt/tack.git
cd tack
bun install --frozen-lockfile
```

毎回 tack のルートから起動します。個人領域へのスキル登録は不要です。clone の内容とリンク先を確認し、信頼できる場合だけプロジェクトを承認してください。

### Cantle で相談する

Cantle は別途セットアップします。対話を続けるには ACP 対応クライアントに `bun --no-env-file /absolute/path/to/cantle/src/cli.ts acp` を登録し、tack のルートを開きます。まず一度だけ試すなら、次のパスを Cantle の実際の場所に置き換えます。

```sh
cantle=/absolute/path/to/cantle/src/cli.ts
bun --no-env-file "$cantle" trust --list
bun --no-env-file "$cantle" run 'AGENTS.md、global/AGENTS.md、skills/scoping/SKILL.md を読んで。注文数の上限が10件なのに10件で注文できない。何を確認すればいい？ まだ起票も実装もしないで。'
```

信頼設定は配下にも及びます。未信頼なら上の例のように読み取りを明示します。同名の個人スキルとプロジェクトスキルは Cantle では両方とも除外されます。重複時はこの clone の `skills/<名前>/SKILL.md` を指定します。

### Codex・Claude Code から直接始める

tack 直下で `codex` または `claude` を起動します。初回は「共通指示の git log の条件と、scoping・implement の読み込み元を教えて」と尋ねます。Codex は [AGENTS.md](AGENTS.md) と `.agents/skills`、Claude Code は `CLAUDE.md` と `.claude/skills` から、同じ[共通指示](global/AGENTS.md)と[スキル](skills)を参照します。

一覧にない場合はこの clone の `skills/scoping/SKILL.md` や `skills/implement/SKILL.md` を直接指定します。別の場所が表示されたら、`~/.claude/skills` や `~/.agents/skills` に同名のスキルがないか確認してください。別のリポジトリから直接起動した場合は、この設定が引き継がれるとは限りません。

## 相談から実装完了までの例

### 1. 対象を選ぶ

開発対象を Git 管理外の `repos/<名前>/` に独立して clone します。以下の `owner/orders` と Issue 番号は例です。既存の checkout を使うなら clone を省き、`target` に絶対パスを指定して相談相手にも伝えます。

```sh
tack="$PWD"
git clone https://github.com/owner/orders.git repos/orders
target="$tack/repos/orders"
git -C "$target" rev-parse --show-toplevel
git -C "$target" remote -v
```

Git ルートが対象自身で、origin が意図した公開先か確認します。tack 自身はこのルート、Rein の開発は `repos/rein/` です。`rein/` は tack の検査専用の固定版 submodule です。

### 2. 課題を整理し、完了条件を決めて起票する

何を解決するか迷うときは、利用者の困り事から始めます。

> /discovery で、注文の再送で二重登録が起きる原因と対策を壁打ちしたい。問い合わせと利用ログをもとに、運用で防げるかも考えて。起票はまだしないで。

見送りや追加調査で終えても構いません。複数の Issue に分ける場合は、判断の根拠と、全件を終えたときに元の困り事が解消したかを確かめる方法を残します。コード上の問題を探すときは [sweep](skills/sweep/SKILL.md)、明確な一件なら直接 /scoping を使います。

> /scoping で orders の注文上限を調べて。上限は注文1回につき明細10行。10行ちょうどで注文できない。再現と既存 Issue を調べて、重複がなければ owner/orders に起票して。

発生日時、環境、仕様の出典を共有します。検証環境で再現したら、たとえば次の内容を合意します。

- **範囲**　注文画面から確定までの明細数の判定。商品の合計個数や在庫の条件は変えない。
- **完了条件**　他の条件が同じなら9行と10行で注文が成立し、11行では上限超過を表示して注文を作らない。
- **見逃しやすい失敗**　API が10行を受け付けても、画面の注文ボタンが無効なら未達。境界値テストに加え、画面から確定まで確認する。

リスクに応じて AI が独立レビューを最大1回行います。重大な未決事項がなく、重複や公開先の確認が済めば、そのまま起票して URL と概要を返します。起票だけで実装は始まりません。

公開前に確認したいときは「起票前に本文を見せて」と添えます。「調査だけ」「下書きまで」と指定すれば公開せずに止まります。

### 3. 合意済みの Issue を実装する

引き渡すのは Issue の URL だけです。実装には OPEN の Issue、種別付きの題、本文の範囲と完了条件が必要です。新規起票では `## 範囲` と `## 完了条件` に記載します。既存 Issue では同じ内容を本文から特定できれば進めます。コメントは補足として確認し、要求変更が必要なら合意を取り直します。

検証の指定は本文の `## 検証` 直下に必要な行だけ書きます。`- ローカル検査必須` と `- 撮影必須` は開始引数に反映されます。実装中に判明した画面や操作の変更も担当の報告で撮影対象に追加し、合流検査後、レビュー前に撮影します。実装や PR 公開の許可は依頼から判断します。

> /implement で https://github.com/owner/orders/issues/42 を実装して。ローカル検査は必須。PR は公開しないで。

Cantle を使う場合、可変の引数や長時間の処理は許可済みの端末担当に渡します。担当は sandbox 外での実行許可を確認して次を実行し、結果を Cantle に返します。別のシェルでは `tack` と `target` を設定し直してください。

```sh
cd "$target"
bun "$tack/skills/implement/scripts/launch.ts" start https://github.com/owner/orders/issues/42 --no-publish
```

1. 出力の `repository`、`base`、`worktree`、Issue 本文、検査方法を確認します。必須の検査や画面確認ができなければ、先に検証方法と担当を決めます。
2. `next.condition` の条件が満たされたら、同じ出力の `next.args` を配列のまま同じスクリプトに渡します。初回の合意時に担当を `--provider codex` か `--provider claude` で指定します。Issue から判定した `check_required` と `capture_required` は自動で適用されます。追加で検査や撮影が必要な場合だけ、`optional_flags` から `--require-check` や `--capture` を付けます。端末担当は引数と許可範囲を毎回照合します。
3. 実装と独立検証を合流し、レビューと最終検査を経て対象の作業ブランチにコミットします。報告では9・10・11行の実測結果と、画面から注文できた根拠を確認します。画面が未確認なら、その点を残して報告します。

読み取り権限でローカル作業と公開状態の確認ができます。書き込み権限は公開時に確認します。公開も依頼する場合は開始時の `--no-publish` を外し、公開前に PR 本文、公開先、base、head を確認します。公開禁止で開始した作業の制限変更は人が判断します。

### 公開時に確認するもの

implement は通常の PR を直接作成するため、CI や添付の確認中もレビューできます。Draft の作成依頼や既存の Draft が対象の場合は停止します。ホストが同じリポジトリ・公開中の PR・先頭コミットに対する全検査の成功を確認できれば、再照会は不要です。監視がない場合や結果が不明な場合、失敗時には返された `--verify` を使います。

ホストに監視機能がなく CI が実行中なら、親エージェントは返された `listen`（`gh event listen`）で PR ごとに最大30分待ちます。接続・再接続時と、検査の完了、先頭コミットや PR 状態の変更時に `--verify` で再確認します。通知を利用できない場合や時間切れの場合も再確認し、未完了なら再開方法を報告します。

公開を依頼された場合、親エージェントが失敗ログと差分を調べます。今回の変更に起因する不具合は、同じジョブの失敗を再確認し、対象コミットと修正理由を通常の `--recover continue` に渡します。検証・レビュー後に同じ PR を更新し、CI を再確認します。修正回数は会話で管理し、同じ原因の再発、2回の修正失敗、履歴不明の場合は停止します。一時的な基盤障害は失敗ジョブだけを1回再実行します。原因不明、範囲外、監視のみの依頼では変更せず報告します。

| 工程 | 必要な情報と確認 |
| --- | --- |
| 本文の作成 | `publication-body` で親エージェントが合意内容、検証結果、レビューと添付を確認し、Markdown を書きます。参照先は対象コミットへのリンクと採用理由を記載します。 |
| 公開の実行 | 公開依頼がある場合だけ、返された `--publish` の引数と標準入力の `{"body":"本文"}` で公開します。本体が対象を再確認し、Issue、コミット、検査結果、添付を組み立てます。送信直前に公開対象と本文を合わせたダイジェストだけを `publication_digest` に保存します。 |
| PR の作成・更新 | 公開先、権限、対象ブランチと既存 PR を照合します。更新時は push 後にも PR を読み直し、他者による本文の変更を検出したら編集を止めます。 |
| 送信後・復旧時 | GitHub から読み戻した PR の番号、URL、作成者、対象ブランチ、コミット、本文、閉じる Issue と添付の参照を照合します。一致した場合だけ `publication` に最新の1件を記録します。本文のダイジェストは添付先 URL を含む公開後の本文から計算します。送信結果が不明なら再送せず、親エージェントが既存 PR を確認します。一致したら `--recover published` で照合・記録します。添付漏れや他者の編集があれば停止します。 |
| 公開後の検証 | 公開記録と現在の PR を照合し、公開済みコミットの CI を確認します。手元の変更は警告として報告します。CI の再確認では、変更後の Issue や作業中のコードへの適合を判定しません。 |

### 並列実行と再開

同じポートや外部データベースを使う場合は、起動・再開時に `LAUNCH_TEST_JOBS=1` を指定して合流検査とレビューの再現検査をそれぞれ直列にします。指定範囲は1〜4、既定は CPU 数と4の小さい方です。合流時の Bun テストはファイル別のプロセスで、npm テストは各コピー内で直列に実行します。

| 工程 | 実行と再利用の条件 |
| --- | --- |
| 準備 | 独立検証と合流でベースを一度取得し、Git 管理情報と作業場所はコピーごとに分けます。両者の完了後、合流コピーの事前検査を通過してから独立側と実装側の比較用コピーを作ります。再開時もコピーを作り、取得キャッシュを優先して各 lockfile から依存関係を入れます。 |
| 合流準備 | 競合を解消し、整形した合流コピーを検査します。ルートの lockfile に対応するランナーと `check:static` がある場合は、全件比較の前に実行します。最終検査は別に実行します。 |
| 比較 | 合流検査をやり直すときは、独立側・実装側・合流後の3つのコピーでテストを再実行します。中断前に成功したファイルも対象です。 |
| 適用中の中断 | 作業ツリーに変更を適用する前に、適用後のツリーと合流記録の場所・ダイジェストを保存します。再開時は記録を照合し、適用済みの変更を重ねずに検査をやり直します。静的検査の失敗を修正担当に引き渡す場合も同じです。 |
| 修正後 | 修正でツリーが変わらなかった場合も、合流テストを実行し、要件とテストの対応付けを再判定します。修正の採否は両レビュアーが改めて判断します。 |
| 最終検査 | 開発側の検査中に別の隔離環境を準備し、成功後に隔離側で全件検査します。開発側が失敗したら準備を中止します。隔離側の600秒には準備を含め、開発側の完了待ちは除きます。同じツリーで隔離検査まで合格した記録は再開時に使えます。タイムアウトしたら原因を解消し、明示的に再開します。作業ツリーが変わっていなければ、保存した実装と独立テストを使って合流検査からやり直します。 |
| レビュー | 同じレビュー内で Git ツリー、再現テストまたは検索ルール、注入する故障が一致すれば実測結果を共有します。引用、変更範囲、採否は指摘ごとに判断します。 |

比較用の子プロセスには並列数、セッション識別子（`CODEX_THREAD_ID`、`CLAUDE_CODE_SESSION_ID`）、`SHLVL`、`_` を渡しません。

合流時は tack がテストの欠落・重複、実行状態、アサーション数の変化、記録の整合性を確認します。AI は合意とテストを照合し、入力が検証まで届くか、モックや共通処理が不具合を隠していないかを判断します。アサーションが減った場合は検出力を保てる根拠を求め、必要に応じて AI が作った追加検査を tack が実行します。

### 所要時間を確認する

`start_ms` は起動、`preparation_ms` は合意時の作業場所の準備にかかった時間です。以降は `inspect.local` の `summary` で確認できます。並行する工程や親子の工程は時間が重なるため、単純に合算できません。

- `stage_timing.history` には各工程の開始・終了時刻、所要時間（`duration_ms`）、成否を記録します。`workflow` は準備後の実行1回分です。再開までの待ち時間は含みません。終了記録がなければ `unfinished` とし、実行中か中断したかは判定しません。
- `stage_timing.stages` は工程別の回数と累計時間です。未実行、終了記録の欠落、ログの破損で合計が確定しない場合は `null` になります。`publish` と `verify` は確認値の検査を含む試行です。送信結果は公開記録で確認します。
- `final-check` は最終検査全体の経過時間です。内訳は `development-check`、`isolated-prepare`、`isolated-check` です。
- `parallel_timing` は担当別の合計、並行区間、待ち時間を示します。担当別の時間とトークンは `usage_history` で確認できます。

## 中断・失敗時の対応

| 状況 | 次の操作 |
| --- | --- |
| 途中で止まった | 同じ `start` を再実行し、`existing` と `worktree` を照合します。状態だけを見るには `inspect.local` の引数を使います。 |
| 作業場所が違う | 元の clone で `git worktree list` と origin を確認します。作業場所は元の clone に隣接する `repos/orders-worktrees/implement-42` です。 |
| 検査やレビューで止まった | `reason` と `detail` を確認します。`ask` は人の判断を待ちます。合意を変える場合は scoping に戻ります。`last_check.changed` が `true` なら検査中に作業ツリーが変わっています。変更がなく、検査失敗時の `last_check.isolated` が `false` なら、開発側は通り、隔離コピーの準備または検査で失敗しています。 |
| 公開の結果が分からない | 再送せず、GitHub と手元の記録を照合します。PR の公開状態は `inspect.publication` の引数で確認します。 |

会話を再開しても作業記録の代わりにはなりません。古い確認値やログ内のコマンドは使わず、[停止と報告](skills/implement/SKILL.md#stops-and-recovery)に従います。

[recurrence](skills/recurrence/SKILL.md) を指定すると、会話やレビューで繰り返した指摘を実際の変更と照合し、手戻りを減らす方法を提案します。指摘当時と現在の対策を区別し、見逃した理由に応じて、どの工程で何を変えるかを示します。防ぎたい例と残したい正常例を対にし、対策済みなら追加の変更を勧めません。必要に応じて、利用可能な recall の索引や Git・PR の履歴を参照します。調査だけの依頼では根拠と未確認点を報告して終了します。選んだ改善案の Issue 化は scoping、合意済み Issue の実装・公開は implement に別途依頼します。

## tack の開発と検証

初回と worktree を作ったときは、固定版の Rein と Bun を準備します。Node.js 26 と npm が必要です。

```sh
git submodule update --init -- rein
version=$(node -p "require('./package.json').packageManager")
bun_path=$(npm exec --yes --package="$version" -- sh -c 'command -v bun')
export PATH="$(dirname "$bun_path"):$PATH"
bun install --frozen-lockfile
```

コードやテストを変えたらコミット前と作業終了前に `bun run check:feedback` で静的検査と影響範囲のテストを実行します。assurance のテストを変えた場合や影響範囲が不明な場合は `bun run check` も実行します。

- 編集が一区切りついたら、例えば `bun run check:edit bin/check-edit.ts skills/_lib/tests/style.test.ts` で直近の編集をまとめて検査します。指定した JS・TS ファイルの必須 lint とスタイル助言、`.ts` のファイル単位の型検査と ast-grep を並列実行します。助言だけなら成功します。保存時の自動起動はなく、Git 差分の取得やテスト実行も行いません。
- `bun run lint:changed` は HEAD との差分、`bun run lint:staged` はステージ済みの差分を対象にします。必須の lint は対象ファイル全体に実行します。助言は指摘位置が追加・変更行にあるものを表示します。新規ファイルや行を特定できない場合は全件を表示します。全体の助言は `bun run lint:style` で確認できます。
- 助言の対象は深いネスト、括弧のない入れ子の三項演算子、単純な `for...of` での `push`、`forEach`、空の `catch` や固定値を返す `catch` などです。逐次実行や例外時の後始末が必要な場合は残します。
- implement のプロバイダーを変更するときは、変更前後に `bun test ./skills/implement/tests/child/session.test.ts` でセッション消失と再開時の ID の共通契約を確認します。初回の ID 保存や中断・再開の実プロセス検査は従来のテストで行います。
- 合流判定だけをすぐ確かめるには `bun test ./skills/implement/tests/verification/state.test.ts` を使います。通常の検査では固定シードで300例を生成します。
- 全テストは `bun run test` で実行します。CI は直近の成功した main push から `timings-1`〜`timings-6`（保存7日）を一度だけ取得し、統合した時間表で6組に分けます。取得失敗、組の欠落、重複、不正な値があれば全組がリポジトリの `test-timings.json` を使います。PR の更新時は同じ PR の旧実行だけを中止します。
- 各組は同じ時間表を使い `bun run test --shard=1/6` の分子を 1〜6 に替えて再現できます。自動取得した場合は Check の plan ログの実行番号を使って `gh run download 実行番号 -p 'timings-*' -D "$dir"` で空の一時ディレクトリに取得し、`jq -s '{version:1,files:(map(.files)|add)}' "$dir"/timings-*/test-timings.json > "$dir/merged.json"` で統合して `bun test --parallel=7 --timings="$dir/merged.json" --shard=1/6 ./skills ./hooks` とします。
- 証明とモデルは `bun run check:proofs`（Lean、elan が必要）と `bun run check:tla`（TLA-ts）で検査します。CI は TLA-ts、`bun run check:proofs --lean`、`bun run check:proofs relations` を並列実行します。依存関係の照合は4プロセスで分担します。保証は証明とモデルの範囲に限られ、実際の Git やプロセスの動作は通常のテストで確かめます。
- コミット前後に検査する hook は任意です。`bun hooks/rein.ts <claude|codex|agy>` が登録内容を出力します。固定版の Rein は、同じ呼び出しで通常のコミットが1件だけ作られ、submodule を含む作業ツリーとコミットの一致を確認できた場合に限り、事前検査の成功を一度だけ再利用します。手動の `bun run check:feedback` は毎回実行します。
- [読み取り専用の点検](skills/sweep/SKILL.md)、[外部資料の調査](skills/use-cli-scout/SKILL.md)、[過去の判断の検索](skills/use-cli-recall/SKILL.md)

### 夜間検査

毎日 03:17 JST に GitHub Actions の Nightly verification で次の検査と性能集計を並列実行します。PR の全テストと証明は引き続き毎回実行します。手元では最初の3つを `bun run check:nightly` で順に実行できます。

- `bun run check:properties` で合流判定の生成例を2万件に増やします。失敗した回は `GITHUB_RUN_NUMBER=実行番号 bun run check:properties` で再現できます。fast-check が示す最小の反例で、対象ファイル、スイート、テスト名と実行状態を確認します。
- `bun run check:faults` で Rein が正常版と故障版を別々のコピーで検査します。正常版の失敗、置換できない定義、見逃した故障は失敗です。個別に確認するには `./bin/rein improve faults proofs/faults/rejoin.json` のように指定し、故障版の失敗理由も確認します。
- `bun run check:stress` で実装と独立検証の完了順を入れ替え、反映直後とテスト途中の中断から再開する計4ケースを各5回実行します。途中の失敗も検査結果に残ります。
- `bun run test --randomize --seed=実行番号` でテスト順への依存を調べます。同じ実行番号で順序を再現できます。

Nightly の performance は Check の直近40件の成功実行を調べます。PR はワークフロー作成から check と proofs が両方終わるまで、各組はジョブ作成から開始まで、開始から Test まで（静的検査を含む）、Test 自体を集計します。時間表の取得にかかる待ち時間もワークフロー作成から plan 完了まで別に表示します。前述の4項目の p50 / p95 の暫定予算は順に 60 / 120秒、5 / 15秒、15 / 30秒、30 / 60秒です。超過時は警告を出します。Lean は main と PR のキャッシュヒット時の復元とミス時の新規インストールを比較し、両方の実績があり復元の中央値が同じか遅いときに警告します。共通の elan 導入と証明時間は除きます。

合流検査を変更するときは、次の故障を正常版と同じテストで検出できるか確認します。故障を入れた箇所を廃止するときも、対応する振る舞いを新しい実行経路で確かめます。

| `proofs/faults/` の定義 | 検出する故障 |
| --- | --- |
| `inventory.json` | 共有処理の変更や競合解消で消えたケース、スキップ、実装側だけ・合流後だけの重複を見逃す |
| `integration.json`、`assertions.json`、`reductions.json`、`verdict.json` | 重複・実行エラーを実行済みと扱う、修正前や独立側にあったアサーションの消失を見逃す、独立判定の拒否を無視する |
| `handoff.json`、`verification.json` | 計測中に編集された独立側コピーや別のベースの結果を採用する |
| `applied.json`、`rejoin.json`、`publication.json` | 改変した合流記録を使う、実装側の比較を省く、中断後に競合解消を再依頼・再適用する、作成済みの PR を再送する |
| `isolated.json` | 隔離環境の全件実行指定を失う、開発側の比較元を引き継ぐ |

### 検証ツール

| 目的 | コマンド |
| --- | --- |
| 固定版 Rein と Bun の確認 | `./bin/rein --doctor` |
| 別のコミットで検証 | `bin/tack-verify.ts <revision> -- <command>`。外部への書き込みは制限しないため、信頼できる版だけを指定します。 |
| Rein の更新候補と現行版を比較 | `bun run update:rein <40桁のSHA>`。公開を依頼された場合に限り `--draft` を付けると、ブランチを push して draft PR を作成します。 |

## 対応環境と制約

- macOS で Codex CLI 0.179.0 と Claude Code 2.1.353 の指示・スキル読み込みを確認しました。試験用 Issue では GitHub の応答を模擬し、Codex でローカル実装とレビューまで確認しました。Claude Code での全工程と実際の PR 公開はこの試験の対象外です。
- Cantle `645dc37` で CLI の相談と ACP の会話再開を確認しました。登録コマンドは作業場所と引数が固定で、上限は60秒・出力合計64 KiB です。実行担当がいなければ未実行で止めます。Claude Code の個人設定や hook は Cantle には適用されません。
- 画面撮影には tack 直下で `bun run playwright install --only-shell chromium` を実行します。対象が npm の lockfile を使う場合は npm も必要です。指摘の再現テストは Bun で実行するため、Node.js での動作は別に確認します。
- 出典確認には `scout`、X の記事には `xr`、過去のセッション検索には `recall` を使います。Antigravity CLI はログイン要求まで確認し、プロジェクト指示の読み込みと全工程は未確認です。

[MIT License](LICENSE)
