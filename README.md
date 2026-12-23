# tack

tack は、アイデアや不具合の相談から、GitHub Issue の作成、実装、独立検証、レビューまでを進めるためのスキルと実行ツールです。相談だけで終えても、合意済みの Issue から始めても構いません。実装は手元で完了でき、公開を依頼した場合は draft PR の作成、CI の確認、ready への切り替えまで進めます。

## 誰が何をするか

| 担当 | 役割 |
| --- | --- |
| 人 | 何をもって完了とするかを決め、起票・実装・PR 公開の範囲を指定します。マージも人が決めます。 |
| Cantle | 相談の窓口です。不明点を整理し、合意と実行結果から次の操作を判断します。 |
| tack | [discovery](skills/discovery/SKILL.md) で必要に応じて課題を整理し、[scoping](skills/scoping/SKILL.md) で合意を Issue にまとめ、[implement](skills/implement/SKILL.md) で実装と独立検証を別々に進め、合流・レビュー・再開を管理します。 |
| Codex・Claude Code | 許可された端末で tack の手順を実行します。相談から直接始めることもできます。 |
| [Rein](https://github.com/thkt/rein) | 導入済みのリポジトリで、変更に関係するテストの選択や変異検査を担います。 |

## 導入と起動

Git、Bun 1.5.0、シンボリックリンクを使える環境を用意します。GitHub を操作するときは `gh`、実装には `codex` または `claude` の CLI を用意し、それぞれログインを済ませてください。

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

検証の指定は本文の `## 検証` 直下に必要な行だけ書きます。`- ローカル検査必須` と `- 撮影必須` は開始引数に反映されます。実装や PR 公開の許可は依頼から判断します。

> /implement で https://github.com/owner/orders/issues/42 を実装して。ローカル検査は必須。PR は公開しないで。

Cantle を使う場合、可変の引数や長時間の処理は許可済みの端末担当に渡します。担当は sandbox 外での実行許可を確認して次を実行し、結果を Cantle に返します。別のシェルでは `tack` と `target` を設定し直してください。

```sh
cd "$target"
bun "$tack/skills/implement/scripts/launch.ts" start https://github.com/owner/orders/issues/42 --no-publish
```

1. 出力の `repository`、`base`、`worktree`、Issue 本文、検査方法を確認します。必須の検査や画面確認ができなければ、先に検証方法と担当を決めます。
2. `next.condition` の条件が満たされたら、同じ出力の `next.args` を配列のまま同じスクリプトに渡します。この例では初回の合意時に `--require-check` がなければ付け、担当を `--provider codex` か `--provider claude` で指定します。画面変更や必要媒体があれば `--capture` の有無も確認し、不足時に付けます。端末担当は引数と許可範囲を毎回照合します。
3. 実装と独立検証を合流し、レビューと最終検査を経て対象の作業ブランチにコミットします。報告では9・10・11行の実測結果と、画面から注文できた根拠を確認します。画面が未確認なら、その点を残して報告します。

公開も依頼する場合は開始時の `--no-publish` を外し、公開前に PR 本文、公開先、base、head を確認します。公開禁止で開始した作業の制限変更は人が判断します。

### 並列実行と再開

同じポートや外部データベースを使う場合は、起動・再開時に `LAUNCH_TEST_JOBS=1` を指定して合流検査とレビューの再現検査をそれぞれ直列にします。指定範囲は1〜4、既定は CPU 数と4の小さい方です。合流時の Bun テストはファイル別のプロセスで、npm テストは各コピー内で直列に実行します。

| 工程 | 実行と再利用の条件 |
| --- | --- |
| 準備 | 独立検証と合流でベースを一度取得し、Git 管理情報と作業場所はコピーごとに分けます。初回は先に終わった側から準備し、独立検証で追跡対象が決まり次第、比較を始めます。再開時もコピーを作り、取得キャッシュを優先して各 lockfile から依存関係を入れます。 |
| 合流 | 両側を並行して比較します。合意、検証記録、対象ツリー、テスト一覧、コマンドと実行ファイル、環境変数が一致し、全件成功を照合できた側だけ比較結果を再利用します。時刻や外部サービスの変化は検知しません。合流後のテストは毎回実行します。 |
| 最終検査 | 開発側の検査中に別の隔離環境を準備し、成功後に隔離側で全件検査します。開発側が失敗したら準備を中止します。隔離側の600秒には準備を含め、開発側の完了待ちは除きます。同じツリーで隔離検査まで合格した記録は再開時に使えます。 |
| レビュー | 同じレビュー内で Git ツリー、再現テストまたは検索ルール、注入する故障が一致すれば実測結果を共有します。引用、変更範囲、採否は指摘ごとに判断します。 |

合流時は tack がテストの欠落・重複、実行状態、アサーション数の変化、記録の整合性を確認します。AI は合意とテストを照合し、入力が検証まで届くか、モックや共通処理が不具合を隠していないかを判断します。アサーションが減った場合は検出力を保てる根拠を求め、必要に応じて AI が作った追加検査を tack が実行します。

### 所要時間を確認する

`start_ms` は起動、`preparation_ms` は合意時の作業場所の準備にかかった時間です。以降は `inspect.local` の `summary` で確認できます。並行する工程や親子の工程は時間が重なるため、単純に合算できません。

- `stage_timing.workflow.active_ms` は準備後の実行時間です。再開までの空白は `between_attempts_ms` に分け、終了記録が欠ける合計は `null` になります。
- `stage_timing.history` は起動別の記録です。`workflow` の `counters` には共通 Git 関数の実行回数・時間と、照合・最終検査の再利用回数が入ります。`publish` と `ready` は確認値の検査を含む試行です。送信結果は公開記録で確認します。
- `final-check` は最終検査全体の経過時間です。内訳は `development-check`、`isolated-prepare`、`isolated-check` です。
- `parallel_timing` は担当別の合計、並行区間、待ち時間を示します。担当別の時間とトークンは `usage_history` で確認できます。

## 中断・失敗時の対応

| 状況 | 次の操作 |
| --- | --- |
| 途中で止まった | 同じ `start` を再実行し、`existing` と `worktree` を照合します。状態だけを見るには `inspect.local` の引数を使います。 |
| 作業場所が違う | 元の clone で `git worktree list` と origin を確認します。新配置の `repos/orders-worktrees/implement-42` と旧配置の `repos/orders/.claude/worktrees/implement-42` が併存する場合も、移動や削除をせず止めます。 |
| 検査やレビューで止まった | `reason` と `detail` を確認します。`ask` は人の判断を待ちます。合意を変える場合は scoping に戻ります。`last_check.stage` が `isolated` なら、開発側では通り、依存を入れ直した隔離コピーで失敗しています。 |
| 公開の結果が分からない | 再送せず、GitHub と手元の記録を照合します。PR の公開状態は `inspect.publication` の引数で確認します。 |

会話を再開しても作業記録の代わりにはなりません。古い確認値やログ内のコマンドは使わず、[停止と報告](skills/implement/SKILL.md#停止と報告)に従います。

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

- 全テストは `bun run test` で実行します。CI は `test-timings.json` の所要時間を使って3組に分けます。各組は `bun run test --shard=1/3` の分子を 1〜3 に替えて再現できます。
- 証明とモデルは `bun run check:proofs`（Lean、elan が必要）と `bun run check:tla`（TLA-ts）で検査します。保証は証明とモデルの範囲に限られ、実際の Git やプロセスの動作は通常のテストで確かめます。
- コミット前後に検査する hook は任意です。`bun hooks/rein.ts <claude|codex|agy>` が登録内容を出力します。固定版の Rein は、同じ呼び出しで通常のコミットが1件だけ作られ、submodule を含む作業ツリーとコミットの一致を確認できた場合に限り、事前検査の成功を一度だけ再利用します。手動の `bun run check:feedback` は毎回実行します。
- [読み取り専用の点検](skills/sweep/SKILL.md)、[外部資料の調査](skills/use-cli-scout/SKILL.md)、[過去の判断の検索](skills/use-cli-recall/SKILL.md)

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

## 形式検証

`/prove` は対象全体、`/prove src/auth` は指定範囲、`/prove 今回の変更` は差分に検証を追加します。`/implement` は判定や状態遷移などが変わると自動で同じ手順を使います。

Home Repo で Bun 1.5.0、Node 26、elan、uv を用意し、`bun install --frozen-lockfile` と `elan toolchain install leanprover/lean4:v4.36.0` を実行します。Z3 は初回に uvx が取得します。

`bun run check:formal repos/example` で対象の `proofs/` 以下を検証します。引数には複数のパスや worktree も指定できます。引数を省くと Home Repo と `repos/*` 直下の全プロジェクトが対象です。コードを実行するため、信頼できる対象だけで使ってください。CI は Git 管理外の `repos/` を検査しません。

| ファイル | 検査内容 |
| --- | --- |
| `*.lean` | Lean の証明。同名の `*.compare.ts` があれば main の標準出力を渡して実装と照合 |
| `*.smt2` | Z3 で反例を探索。全判定が unsat の場合だけ成功 |
| `*.tla.ts` | TLA-ts で状態探索。依存するモデルも proofs 内に置く |
| `*.qnt` | Quint の init・step で inv を検査。固定シードで最大20ステップを1,000回試行 |
| `*.check.ts` | 対象ルートで Bun を実行。不一致は非ゼロで終了 |
