# tack

tack は、thkt が coding agent と作業するための skill と harness を置く repo である。

## skill

| skill | 説明 |
| --- | --- |
| [`scoping`](skills/scoping/SKILL.md) | 要求、完了条件、検証方法を整理し、合意した範囲を GitHub Issue にする。 |
| [`implement`](skills/implement/SKILL.md) | 合意済みの GitHub Issue を `launch.ts` で実装、検証、レビューし、draft PR の公開、CI の確認、ready への切り替えまで進める。 |
| [`use-cli-scout`](skills/use-cli-scout/SKILL.md) | `scout` で、web の検索、渡された URL の取得、最新の文書の確認、GitHub の repo の調査をする。 |
| [`use-cli-recall`](skills/use-cli-recall/SKILL.md) | `recall` で、索引を作った過去の session から以前の決定と繰り返す問題を探し、module に初めて触れるときの経緯を取り戻す。 |
| [`sweep`](skills/sweep/SKILL.md) | 10 観点（指示の棚卸し `instructions`、TypeScript の削減 `simplify` など）か自由記述から 1 つを選んで読み取り専用で点検し、根拠と検証案を file:line 付きで返す。選んだ指摘は `/scoping` へ渡す。 |

## 要るもの

| 道具 | 使う skill |
| --- | --- |
| `bun` | `scoping`、`implement`、`sweep`、`use-cli-scout` の script |
| `npm` | `implement` で対象の tree のルートに `package-lock.json` があり `bun.lock` がないとき。レビュー指摘の再現テストは `npm ci --ignore-scripts` で依存を入れ、`bun test` で実行する。Node.js での動作との一致は保証しない |
| `git` | `scoping`、`implement`、`sweep` |
| 認証を済ませた `gh` | `scoping`、`implement` |
| `claude`（Claude Code の CLI） | `implement` を Claude Code から呼ぶとき。`launch.ts` が、実装とレビューの session を `claude` で起動する |
| `codex`（Codex の CLI） | `implement` を Codex から呼ぶとき。`launch.ts` が、実装とレビューの session を `codex` で起動する |
| `agy`（Antigravity CLI） | `implement` を agy から呼ぶとき。`launch.ts` が、実装とレビューの session を `agy` で起動する |
| `scout` | `use-cli-scout` と、`scoping` の出典の確認 |
| `xr` | `use-cli-scout` で X の投稿や記事を読むとき |
| `recall` | `use-cli-recall` |

`implement` の再発防止ルールの検証には、組み込みの `bun lint` が使える Bun 1.5.0 が必要。下の「Rein で検査する」の手順で固定版を `PATH` の先頭に置き、そのシェルから agent を起動する。

画面を撮影する場合は tack のルートで `bun install --frozen-lockfile` と `bun run playwright install --only-shell chromium` を実行する。対象 repo には撮影用の依存を入れない。

## 入れ方

シンボリックリンクを使える環境で次を実行する。tack を Home Repo とし、毎回このルートから起動する。ユーザー領域への登録は不要。

```sh
git clone https://github.com/thkt/tack.git
cd tack
codex  # Claude Code なら claude、Antigravity CLI なら agy
```

初回は利用する CLI の案内に従ってアカウントにログインする。clone の内容とリンク先を確認し、信頼できる場合だけプロジェクトを承認する。別 repo の読み書き、コマンド実行、sandbox 外の操作はホストの要求に応じて範囲を確認して許可する。GitHub 操作には別途 gh の認証が必要。

| ホスト | ルートの指示 | スキル |
| --- | --- | --- |
| Claude Code | CLAUDE.md | .claude/skills |
| Codex | AGENTS.md | .agents/skills |
| Cantle（相談・進行判断） | 信頼済みの起動ディレクトリ直下の AGENTS.md | .agents/skills |
| agy（起動のみ確認、読み込み未確認） | AGENTS.md | .agents/skills |

CLAUDE.md は [ルートの指示](AGENTS.md) にリンクし、そこから [共通指示](global/AGENTS.md) を読む。スキルは [skills](skills) にリンクしている。起動後、共通指示の git log の条件と scoping・implement・sweep の読み込み元を尋ね、上の経路またはこの clone 内の原本を指すか確認する。別 repo から直接起動した場合の継承は前提にしない。

### Cantle を入口にする

対話を続けるときは ACP 対応クライアントに `bun --no-env-file /absolute/path/to/cantle/src/cli.ts acp` を登録し、tack ルートを開く。CLI で相談だけ試す場合は、次のように Cantle の checkout を指定する。

```sh
cantle=/absolute/path/to/cantle/src/cli.ts
bun --no-env-file "$cantle" trust --list
bun --no-env-file "$cantle" run 'AGENTS.md と global/AGENTS.md を読み、/scoping で集計を速くする相談に乗って。起票はまだしない。'
```

- 信頼設定は配下にも及ぶ。未信頼なら上の例のように指示を明示的に読ませる。信頼済みならプロジェクト登録だけでよい。個人領域と同名のスキルは同じリンク先でも両方除外される。既存の設定を残して使う場合は `skills/scoping/SKILL.md` など原本を指定する。対象 repo の指示が読めない場合は実行担当に確認を頼む。
- 合意後、起票の許可を確認して [scoping](skills/scoping/SKILL.md) の手順で重複と公開先を照合する。実装には [implement](skills/implement/SKILL.md) を使う。Cantle は合意と次の操作を判断し、許可された端末の担当が対象 repo で `bun /absolute/path/to/tack/skills/implement/scripts/launch.ts start 42 --no-publish` を実行する。42 は対象 Issue に置き換える。
- 担当は結果を Cantle に返す。Cantle が示す引数を実際の `next.args`、追加条件、公開許可と照合してから、同じスクリプトへ配列のまま渡す。実装担当の指定は初回の resume で `--provider codex` または `--provider claude`。中断後は同じ worktree の記録から再開する。実装と独立検証の会話を相互に転送しない。
- Cantle の登録コマンドは作業場所と引数が固定で、上限は60秒・出力合計64 KiB。短い検査に限って使う。動的な resume や長い実装を登録せず、汎用シェルも登録しない。Claude Code の個人設定や hook は Cantle の権限制御には使えない。

### 参照先を選ぶ

開発対象を `repos/<名前>/` に独立して clone する。例えば `repos/rein/` を用意すれば、tack のルートから起動した agent に「rein の今の変更をレビューして」と頼める。検査専用の固定版 submodule `rein/` は開発対象に使わない。既存の外部 checkout を使うときは場所を明示する。

agent は `git -C repos/rein rev-parse --show-toplevel` が `repos/rein/` 自身を指すことを確認する。対象がない、空、Git ルートが違う、候補が複数ある場合は、別の checkout で代用せず利用者に確認する。対象のルートで AGENTS.md、README、作業箇所の規約を読み、レビューではステージ済み・未ステージの差分と未追跡ファイルを確認する。

旧 `repos.local.md` は参照しない。既存のファイルはそのまま Git 管理外に保つ。

### 対象を配置して作業を始める

tack 直下の `repos/` は Git 管理外で、各対象を独立した clone として置ける。既存の外部 checkout はそのまま使える。以下では注文 API の Issue 42 を扱う。URL と場所は実際の対象に置き換える。

```sh
tack="$PWD"
git clone https://github.com/owner/orders.git repos/orders
target="$tack/repos/orders"
git -C "$target" rev-parse --show-toplevel
git -C "$target" remote -v
bun "$tack/skills/implement/scripts/launch.ts" start https://github.com/owner/orders/issues/42 --repo "$target"
```

1. 外部 checkout では clone を省き、`target` にそのルートを指定する。空の子で Git が親を返すと launch は停止する。番号だけで開始する場合は origin の案件になる。対象の取り違えを避けるには Issue URL を使う。
2. 出力の `repository`、`base`、`worktree`、Issue 本文、検査方法を確認する。合意後は同じスクリプトに `next.args` を渡し、各段階の `next.instruction` に従う。必要な検査には合意時に `--require-check` を付ける。公開しない場合は開始時に `--no-publish` を付ける。
3. 実装と独立検証は別の場所で行い、合流結果を対象の branch にコミットする。公開前にレビュー結果と PR 本文、対象の owner/repo、base、head を照合する。公開の許可がある場合だけ Draft 作成へ進む。
4. 中断後は同じ start を再実行し、`existing` と `worktree` を確認する。状態だけを見るには `inspect.local` の引数を使う。新規作業は `repos/orders-worktrees/implement-42`、旧配置は `repos/orders/.claude/worktrees/implement-42`。両方が存在する場合、別 clone の作業や記録の不一致がある場合は停止する。元の clone で `git worktree list` と origin を確認する。既存作業は自動で移動・削除しない。新規作業の親ディレクトリが別の場所へのリンクなら、作成前に停止する。

隔離検査の導入前に合格した記録は、同じ tree を再開したときに再検査する。以前の公開確認値を使わず、再開後に表示される引数を確認する。

新配置だけでは tack の依存が親から見える。最終検査では対象の `check:feedback` が成功した後、同じ tree を一時コミットにして [隔離検証](#コミットを比較する) でも実行する。隔離側だけに `REIN_BASE=HEAD` と `REIN_FULL=1` を指定する。履歴のないコピーでも比較元を解決でき、差分の有無にかかわらず Rein の全 quality を実行する。開発側の比較元は変更しない。失敗した場合はコミットせず、`last_check.stage` が `isolated` なら `development` と `log_tail` で開発側の成功と隔離側の失敗を確認できる。依存の再取得や履歴を必要とする独自の検査は失敗することがある。lockfile や検査スクリプトがなく検査を省略した場合は、隔離検査済みとは扱わない。

### 既存設定の確認・移行・復元

旧手順を使った場合は tack 直下で次を実行する。表示された同名スキルは二重登録の候補。一覧には同名の片方しか出ないことがある。新しいセッションで「sweep の手順だけを読み、実行せずに読み込んだ SKILL.md の絶対パスを示して」と依頼し、実際の読み取り履歴や Skill のベースディレクトリをこの clone と照合する。他の同名スキルも同様に確認する。通常ファイル内の追記や別名のリンクは個別に確認する。

```sh
for file in "$HOME/.claude/rules/global.md" "$HOME/.codex/AGENTS.md" "$HOME/.gemini/AGENTS.md"; do
  if [ -e "$file" ] || [ -L "$file" ]; then ls -ld "$file"; fi
done
for dir in "$HOME/.claude/skills" "$HOME/.agents/skills" "$HOME/.gemini/config/skills"; do
  for source in skills/*/SKILL.md; do
    name=${source%/SKILL.md}
    file="$dir/${name##*/}"
    if [ -e "$file" ] || [ -L "$file" ]; then ls -ld "$file"; fi
  done
done
```

他の repo でも必要なら旧設定を残し、重複に注意する。旧リンクの global/AGENTS.md は引き続き `~/.local/bin/tack-verify` を使う。tack 直下から起動した場合だけ、この clone の検証コマンドを使う。tack 限定に移す場合は agent を終了し、旧 tack へのリンクと確認できたものだけを、元のパスを記録して新しい退避先へ移す。個人ファイルや他の設定、hooks、settings.json には触れない。例えば次の 1 件を移す。

```sh
backup=$(mktemp -d "$HOME/tack-backup.XXXXXXXX") &&
echo "$backup" &&
mv "$HOME/.agents/skills/sweep" "$backup/sweep"
```

復元時は元の clone を残し、記録した退避先を `backup` に指定する。復元先にファイルやディレクトリ、リンク（壊れたものを含む）があれば中止する。移行・復元後は再起動して読み込み元を確認する。

```sh
(
  dest="$HOME/.agents/skills/sweep"
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    echo "復元先が存在します $dest" >&2
    exit 1
  fi
  mv -n "${backup:?退避先を指定してください}/sweep" "$dest"
)
```

## コミットを比較する

Git と Bun を PATH に置き、対象 repo で同じ検査を版ごとに実行する。例の /path/to/tack は clone の絶対パスに置き換える。

```sh
/path/to/tack/bin/tack-verify.ts HEAD~1 -- bun test ./tests/example.test.ts > old.log 2>&1
/path/to/tack/bin/tack-verify.ts HEAD -- bun test ./tests/example.test.ts > fix.log 2>&1
```

元の依存を親ディレクトリから読み込むのを防ぐため、TMPDIR の実体が対象 repo のルートまたはその配下なら準備前に停止する。TMPDIR 自身またはその祖先に node_modules がある場合も停止する。共有の依存を探索しない repo 外のディレクトリを指定する。

各回で指定コミットだけを取得し、submodule を初期化する。相対 URL の基準には元の origin を使い、未設定なら元の repo を使う。upstream だけを設定していても相対 URL の解決には使わない。コピーには比較元のブランチや履歴がないため、比較元を必要とする rein affected が実行できない場合がある。ルートの bun.lock なら Bun、package-lock.json なら npm で install script を無効にして依存を準備する。どちらもなければインストールを省く。Bun のキャッシュも実行ごとに分けるため、依存の再取得にネットワークが必要な場合がある。作業中の差分は含めない。信頼する版とコマンドに限って使う。外部への書き込みを制限する sandbox ではない。

検査の終了コードを返し、失敗時と INT・TERM・HUP での中断時も今回のコピーとその中の変更を削除する。保存する差分やログはコピー外に出す。中断時は実行中のプロセスグループに同じシグナルを送り、先頭のコマンドが終了した後もグループの後処理を待つ。中断から 3 秒後に残るグループは強制終了する。中断時に ps で追跡できた別グループの子孫にも同じシグナルを送る。取得できなかった子孫や、すでに親から切り離されたプロセスの停止は検査コマンドに委ねる。親が強制終了（KILL）された場合や電源断では後処理を実行できず、子やコピーが残り得る。書き込み権限のないディレクトリなどで削除に失敗するとエラーで終了する。

## 確かめた範囲

- macOS の新規 clone で Claude Code 2.1.353（project 設定のみ）と codex-cli 0.179.0（認証のみの一時ホーム）を起動。上表の経路から git log の規則と 3 スキルを確認した。呼び出しは手順の読み込みまで。設定のない旧版と無関係な repo ではどちらも認識されなかった。
- agy 1.6.1 はログイン要求まで。今回のプロジェクト指示とスキルの読み込みは未確認。
- `implement` の `launch.ts` が起動する `agy` について、CLI のオプション、git worktree の中での sandbox、2 つのレビューを並列に起動できることは、macOS の agy 1.5.25 で確かめた。実物の `agy` で `launch.ts` を 1 巡させることは、確かめていない。
- Cantle `645dc37` の CLI で指示・スキルの読み取りと実装前の引数判断を確認。ACP で読み取りの都度許可とプロセス再起動後の会話再開を確認。長時間の端末実行は別担当。pi は未確認。

## 開発

コードやテストを変えたら、commit の前と作業を終える前に `bun run check:feedback` を走らせる。assurance のテストや、影響を判断できない変更では、`bun run check` も走らせる。

### Rein で検査する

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

### Bun で整形・検査する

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

通常のテストは `--parallel=7` でファイルごとにグローバル環境を分離する。個別に速度を比較するときは `bun test --isolate=modules --parallel=7 ./skills ./hooks` も使える。この場合は組み込みモジュールの変更が後続ファイルに残り得る。

`/implement` の合流と最終検査の工程記録は、`bun skills/implement/scripts/launch.ts resume <worktree> --inspect local` で時間・回数・試行別の成否を表示する。構造化した履歴は summary の `stage_timing` にある。

初回の全 quality 検査には `REIN_FULL=1` を付ける。以後は変更があるときに `bun run check:feedback` で関連テストを実行する。

別の対象を検査する例を示す。`../project` は Rein を設定済みの package への相対パスに置き換え、対象側の手順で依存を入れておく。`src/example.ts` は対象 package 内の検査したいファイルに置き換える。

```sh
target=../project
git -C "$target" rev-parse --show-toplevel
bun run rein --repo "$target" classification --json
REIN_FULL=1 bun run rein --repo "$target" affected
bun run rein --repo "$target" mutation src/example.ts
```

Rein は同じ repo の別 worktree に互換性のある依存記録があれば再利用する。記録は別 repo からコピーしない。選択の理由は `bun run check:affected --explain` で確認できる。

`./bin/rein --doctor` で index の固定 SHA、CLI・Core・commit hook の絶対パスと Bun の実行先・revision を確認する。通常の CLI と下の hook は起動ごとに submodule の HEAD・変更の有無と Bun を照合する。PATH 上に別の rein があれば診断に出る。素の `rein` は使わず、上の `bun run rein --repo` で対象を指定する。未初期化・版違いは `git -C rein status` で変更を確認し、必要な変更を退避してから `git submodule update --init -- rein` で戻す。Bun がないか異なる場合は上の固定版を PATH の先頭に置き直し、同じシェルからホストを再起動する。mise などの shim は同じ実行パスでも移動先で版が変わるため、`--repo` は移動後にも revision を照合する。一方、`--hook` が Bun の版を照合する場所は Home だけ。子の `check:feedback` は子の package ディレクトリを作業場所として起動する。親から引き継いだ PATH と子のバージョン管理設定により、Home と異なる Bun が使われることがある。

### コミット前後の hook を登録する

任意で tack の clone ごとに登録する。Rein プラグインや setup-rein は不要。対象の `.rein.json` と package.json の `check:feedback` があるディレクトリで、そのプロジェクトのスクリプト（独自の静的検査を含む）を実行する。対象のコードを実行するので信頼できる repo に限る。hook は PATH の先頭に固定版の rein/bin を置く。対象が独自の実行ファイルや node_modules/.bin を優先する場合は対象のスクリプトも確認する。

ホストを終了し、tack 直下で利用する行を選ぶ。生成は設定を書き換えない。診断は標準エラーに、登録候補だけが標準出力に出る。

```sh
backup=$(mktemp -d "$HOME/tack-hooks.XXXXXXXX") && echo "$backup"
bun "$PWD/hooks/rein.ts" claude > "${backup:?}/claude.json"
bun "$PWD/hooks/rein.ts" codex > "${backup:?}/codex.json"
bun "$PWD/hooks/rein.ts" agy > "${backup:?}/agy.json"
```

| ホスト | 候補 → tack 直下の登録先 | 再起動後の確認 |
| --- | --- | --- |
| Claude Code | claude.json → .claude/settings.local.json | プロジェクトを信頼し、`/hooks` で Bash の PreToolUse・PostToolUse・PostToolUseFailure と設定元を確認する。local 設定も読み込む |
| Codex | codex.json → .codex/hooks.json | プロジェクトを信頼し、`/hooks` か Review hooks で Bash の PreToolUse と PostToolUse の内容を確認して個別に承認する。両方が Active になるまで未確認 |
| agy | agy.json → .agents/hooks.json | プロジェクトのカスタマイズを許可し、run_command の前後で tack-rein を確認する。1.6.1 でログイン要求まで確認。プロジェクト設定の読み込み・承認・実行は未確認 |

1. 重複候補の表示に加え、Claude Code の `/plugin`、Codex の `/hooks`、`agy plugin list` とユーザー・プロジェクト双方の設定で `setup-rein@rein`、`rein@rein`、旧 commit-hook.ts、手動の check:feedback を探す。候補検出は設定内の文字列照合で、無効な設定も含み、別名や管理設定は漏れ得る。候補があれば有効状態と設定元を記録し、プロジェクト設定を上の退避先に別名でコピーする。ユーザー設定と marketplace は変更しない。Home だけで旧登録を無効にできない場合は重複するホストには追加しない。
2. 候補に埋め込まれた Node.js・Home の絶対パス、判定処理と `--hook` を確認する。新規なら例として `mkdir -p .codex && cp -n "$backup/codex.json" .codex/hooks.json`。既存ファイルは先に別名で退避し、該当イベントの配列に候補の項目だけを足す。旧版の `bin/rein ... --hook || exit 2` の登録があれば置き換える。Claude Code は候補の `enabledPlugins` 内の `setup-rein@rein` と `rein@rein` の false も .claude/settings.local.json に反映する。他のキーは残す。agy は tack-rein キーを追加する。リンクの場合はリンク先を確認するまで書き込まない。clone を移動したり Node.js の実行先が変わったら再生成・再承認する。
3. Claude Code では Home と別 repo で `claude plugin list --json` を比較し、既存の Rein プラグインが Home だけで無効であることを確認する。登録・承認後、使い捨ての Home と子の両方に変更を置き、子の check:feedback だけが作業場所を記録して失敗する状態で、agent に `git -C repos/app commit -m probe` を単独で実行させる。子だけが1回記録され、子の HEAD が動かないことを確認する。成功に戻して同じ内容の事後検査が増えないことも確認する。承認前、対象不明、実行記録なしは通過扱いにせず、対象で `bun run check:feedback`（npm の場合は `npm run check:feedback`）を直接実行する。agy は異常終了・時間切れでも止まらない場合がある。
4. 復元時はホストを終了し、登録後の変更を比較する。新規ファイルは候補と一致する場合だけ別名で退避する。既存ファイルは追加分だけを除き、他の変更がなければ退避した原本に戻す。Claude Code のローカル上書きも元の値に戻す。再起動し、旧プラグインの有効状態・実行先・回数を再確認する。

登録コマンドは Node.js で入力を読み、固定版の検査を呼ぶ。初期化前、版違い、rein 内の未追跡ファイル、Bun 不足、hook 非対応の旧ブランチでは、`ls`、`git -C rein status`、`git submodule update --init -- rein` などの復旧操作を通す。git と commit を含む事前コマンドは安全側に倒して拒否し、事後には検査できない旨を通知する。復旧と `./release.sh` は別々のツール呼び出しに分ける。復旧と commit を同じ呼び出しで行うと、事前に reflog の読み取り位置を記録できず、事後に通知が出ない場合がある。事前記録がない、移動先を特定できない、または前後の hook が動いたか不明なら、対象で `check:feedback` を手動実行し、commit の SHA と内容も確認する。登録した Node.js 自体を起動できなければ通常の端末でローカル設定を退避して再生成する。

macOS の Claude Code 2.1.353 と codex-cli 0.179.0 で、上の子だけの拒否、成功時の1回の検査、間接 commit 後の失敗通知を確認した。Codex ではプロジェクトを信頼した直後は前後とも未承認だった。

旧版の登録コマンドは削除済みの `hooks/commit.ts` を探すため、更新後に候補を再生成し、旧登録を置き換えて再承認する。tack は絶対パスの cwd を確認し、各イベントをそのまま固定版 Rein に1回渡す。移動前後の対応付け・検査先・重複防止・通知は Rein が判断する。

直接 commit は Home から `git -C repos/app commit` を単独で実行する。移動を伴う操作で検査先や比較元が不明なら、通知の有無にかかわらず対象で `check:feedback` を実行し、SHA と内容を確認する。

同じ session で初めて `cd repos/app; ./release.sh` などを実行し、事後に初めて子の reflog の読み取り位置が記録された場合、今回の commit の有無を判定できない。Rein は対象と手動検査の案内を `systemMessage` で返す。Claude Code 2.1.353 の非対話実行ではこの応答を記録できたが、agent の回答に案内は出なかった。初回に対象で commit した場合は表示の有無にかかわらず `check:feedback` を手動で実行する。commit せず移動しただけでもこの案内が出ることがある。次の移動時には前回の記録以降に同じ worktree で他の端末などが作った commit も検査・通知され得る。通知の SHA と対象を確認する。

直接の commit で、検査対象の同じファイルにステージ済みと未ステージの変更がある場合、Rein は `check:feedback` を実行せず commit を拒否する。未ステージの変更が別ファイルにだけ残る場合は、その変更を含む作業ツリーを検査するため、検査内容と commit 内容が異なり得る。前後の入力と reflog で対象を追える `cd repos/app && ./release.sh` などは、事後に失敗した場合に SHA と対象を通知する。commit は残る。同じ session・worktree の事前通過時と内容が変われば再検査する。`commitHook: false` のディレクトリは対象外。変数や複数の移動先、スクリプト内部の別 repo 操作は追えないことがある。通常の端末操作や未承認の hook には適用されない。

`implement` の launch.ts が別 worktree で行う Git 操作は agent の直接の Bash 呼び出しに現れない。合流結果は対象の開発環境と lockfile から依存を入れた隔離コピーの両方で `check:feedback` を実行し、検査した tree と成果物を照合する。子を直接指定した CLI や hook の検査は、この最終検査の代わりにはならない。

### 独立テストと実装側のテストを比較する

通常の合流・再確認では変異比較を行わない。比較を依頼されたら、対象 repo のルートで次を実行する。`launch.json` の `base`、比較対象の合流後の tree（いずれも完全な SHA）、`verification.paths` の各パスを順に渡す。結果は標準出力に返り、実装の記録は更新しない。

```sh
bun /path/to/tack/skills/implement/scripts/compare-tests.ts <base> <tree> <独立テストのパス>...
```

両担当が別々に追加・変更したテストファイルから、同じ変更モジュールを相対パスで直接読み込む組を探す。対象の lockfile から一時 clone に依存を導入し、Rein の quality に入る組だけを `verifyMutation` で検査する。通常の検査でプロジェクト全体の変異は実行しない。

同じ合流結果を比較する間は、Bun の標準収集を使い、Rein の `prepare` がない場合に限り、同じモジュールとテストファイルの単独実行結果を再利用する。判定が揃わない組の結果は保存しない。併用検査は組ごとに別の一時 clone で実行する。

出力の `tree` が比較対象を示す。旧記録の `summary.test_comparison` は当時の tree に対する結果として扱う。各故障の `independent`、`implementation`、`combined` は独立側だけ、実装側だけ、両方の結果を表す。たとえば併用で検出しても、単独の一方だけが検出した境界はそのテストが守っている。実装の変化、検査不能、候補なしなどは `skipped` に理由を残す。一致や未確認を理由にテストを自動削除しない。

### Rein の更新を比較する

更新元は tack の HEAD にある gitlink、更新先は確認済みの Rein の 40 桁のコミット SHA で指定する。新規 clone、worktree、CI とも上の初期化手順を使う。比較には Git、Bun、Rein と依存の取得権限が必要になる。指定版のコードを実行するため、信頼できる版だけを指定する。

```sh
bun run update:rein "$sha"
```

一時 clone ごとに固定版の CLI を使い、tack の分類と、同じ検査用 repo での関連テスト選択・変異結果を SHA とともに出力する。この更新コマンドで比較するのは CLI の classification、affected、mutation である。公開関数 `verifyMutation` を使う明示実行の比較は `bun test ./skills/implement/tests/compare-tests.test.ts` で確認する。value.ts の変更で value.test.ts のみが選ばれ、境界条件の変異がすべて検出されることを確認する。取得失敗・検査失敗・結果の不一致で停止する。手元の変更や検査記録は比較に含めない。

Draft PR を作るときだけ、thkt/tack の最新 main を checkout し、Git の作成者情報と gh の認証を設定して `bun run update:rein "$sha" --draft` を実行する。比較が通ると gitlink だけを push する。更新前後の SHA が同じ組の PR は終了済みも含めて再作成しない。push 後に作成が失敗した場合は同じコマンドで再試行できる。自動マージや push を起点にした更新は行わない。

更新後は PR 本文の更新前 SHA を指定して逆方向に比較できる。復旧にも同じ `--draft` 手順を使う。互換性検査自体が動かない場合は gitlink の更新コミットを新規ブランチで revert し、上の初期化と検査を再実行する。

### 変更に合わせて検証を選ぶ

変更で壊れ得る性質に合わせて選ぶ。例えば、再開後の二重計上を直すなら、再現例を bun test に残し、複数の通知と再開の組み合わせを fast-check で調べる。5つすべてに同じ例を書く必要はない。

| 確かめたいこと | 道具と実行方法 |
| --- | --- |
| 具体的な不具合が再発しないか。Git、ファイル、子プロセスを含めて期待どおり動くか | bun test。対象ファイルを指定して `bun test`、全体は `bun run test` |
| 入力の長さや値が変わっても実装が性質を守るか | fast-check。[入力を生成するテスト](skills/implement/tests/launch-invariants.test.ts)を bun test で実行し、失敗時は縮小した反例を調べる |
| 判定規則が仮定を満たすすべての入力で成り立つか | Lean。`bun run check:proofs` で証明を検査し、判定表を実装と照合する |
| 操作の順序や競合で違反が起きないか | TLA-ts。`bun run check:tla` で有限モデルの到達状態を網羅する |
| 条件の反転や境界値のずれをテストが検出できるか | mutator。`bun run mutation skills/implement/scripts/usage.ts` のように対象を指定し、Rein を通じて検出できなかった変異を調べる |

### 利用量の集計を検証する

[利用量のテスト](skills/implement/tests/launch-codex.test.ts) は fast-check で5セッションの累積値（0〜10）、レビュー開始、読み取りの再起動を組み合わせる。最初のレビュー前は `null`、以後は各セッションの最大値の合計から初回レビュー直前の合計を引いた値を期待する。通知ごとに差分読み取りと全履歴の再集計を照合する。

```sh
bun test ./skills/implement/tests/launch-codex.test.ts --test-name-pattern 'review totals'
```

seed 144 で64手の操作列を64本生成する。再起動時は履歴を残して読み取り関数を作り直す。失敗時は反例と失敗した手を確認する。履歴の編集・切り詰めは固定例で検査する。

生成した操作列の外にも、次の2つの保証がある。いずれもモデルの保証で、実装との照合範囲は限られる。

- [Lean](proofs/Launch.lean) は任意の長さの自然数列で、増分の合計と初期値の和が初期値を含む最大値に一致することを証明する。実装の差分計算とは0〜3の3入力、全64通りで照合する。
- [TLA-ts](proofs/tla/usage.tla.ts) は2セッションに0〜2が届く全到達状態で、再送や逆順でも合計が各セッションの最大値の和と一致することを検査する。実装には両セッションに同じ2値を送る9通りを使う。

### 状態遷移の検証

Node.js 26 と Bun を用意し、`bun install --frozen-lockfile` の後に `bun run check:tla` を実行する。TLA-ts は Node.js で実行し、Bun でモデルの判定と実装の戻り値を照合する。

| モデル | 検査すること |
| --- | --- |
| [steps](proofs/tla/steps.tla.ts) | 1回の自動実行が20手を超えず、同じ操作を連続で呼ばない。 |
| [resume](proofs/tla/resume.tla.ts) | 現在の tree が承認済みで、独立テストの合流と撮影がないときの完了・再試行・停止を、隔離検査の有無を含む256通りで調べる。 |
| [holder](proofs/tla/holder.tla.ts) | PID 記録前の中断、PID の再利用、親の終了、子孫の残存、タイムアウトと別の実行の競合を調べる。 |
| [commit](proofs/tla/commit.tla.ts) | フックがステージ内容を変えたときや、元の HEAD が変わったときに候補の commit を反映しない。 |
| [delivery](proofs/tla/delivery.tla.ts) | 作成済み PR の応答喪失、取り込み先の変更、PR の終了、CI 後の push で二重作成や誤った成功報告をしない。 |
| [review](proofs/tla/review.tla.ts) | Issue の内容が元に戻っても合意の世代を区別する。テストの欠落、未解決の指摘、古い撮影結果、合流記録の不備があると完了しない。 |
| [session](proofs/tla/session.tla.ts) | 二つの worktree の再開記録と実装・独立レビューのセッションを区別する。 |
| [usage](proofs/tla/usage.tla.ts) | 二つのセッションから届く累積出力を、重複や逆順でも一度だけ加算する。 |
| [recovery](proofs/tla/recovery.tla.ts) | 撮影待ちや中断を挟んでも公開禁止・チェック必須の指定と、記録済みの再考回数を保持する。応答の記録前に中断した処理は再開できる。 |

検証の分担は次のとおり。

- `bun run check:tla` は上の9モデルで操作の順序を探索する。[照合スクリプト](proofs/verify-tla.ts) はセッション ID を含む再開判定、独立レビューの担当、複数セッションの利用量を実装と照合する。
- `bun run check:proofs` は elan と Lean 4.36.0 で証明と判定表を検査する。[照合スクリプト](proofs/verify-launch.ts) と[不変条件テスト](skills/implement/tests/launch-invariants.test.ts) は、合流・撮影結果の再利用・レビュー・手数制限について、実装を各入力で一度だけ呼び、Lean の期待値と TLA-ts の判定規則の両方に照らす。再考済みなら再考を指示しないことは Lean の証明と全16通りの判定で確認する。
- 両方を変更したときや [共通の判定規則](proofs/tla/rules.ts) を変えたときは両コマンドを実行する。CI の proofs ジョブは Lean と TLA-ts、check ジョブは利用量のテストを含む通常の検査を実行する。

OS や Git の操作は有限個の状態に抽象化し、実際のプロセスと一時リポジトリを使う回帰テストで補う。タイムアウト時は `ps` で追える子孫を対象にする。PID の再利用を確認できない場合は実行中として扱う。

Git フックは一時的な detached HEAD で実行する。検査済みの tree と一致する場合だけ、元の HEAD を指定して `git update-ref` する。PR の検査は、作成済みの open PR が次の一覧に現れることを前提にする。ready への切り替えと HEAD の照合は別操作なので、変更を検出するまで一時的に ready になることがある。同じ PR と確認できた場合は draft に戻し、復旧を確認できなければ停止して人に確認を求める。

不変条件に違反すると、ログに初期状態からの操作と反例が出る。実装との照合に失敗した場合は、表示された入力で [判定規則](proofs/tla/rules.ts) と [実装](skills/implement/scripts/rounds.ts) を確認する。

[Boundaries.lean](proofs/Boundaries.lean) は所有者の交代後に古い通知で解放しないことや、HEAD を読み取れないときに処理を止めることなどを証明する。全定理に対応する実装の判定表はない。例えば所有権の検査では、読み取れない記録が複数あるときに最小の PID で停止することを実装で別途検査する。

license は MIT である（[LICENSE](LICENSE)）。

### 検証した改善を別件にする

通常の PR 公開は別件を作らない。選ばれた調査や提案は、発生条件・影響・範囲・根拠を添えて [`/scoping`](skills/scoping/SKILL.md) で重複と公開許可を確認する。送信済み・結果不明の案件を別経路で起票しない。

検証済みの改善を Issue と Draft で公開する場合や、既存の別件計画を再開する場合は、対象リポジトリのルートで `bun /path/to/tack/skills/implement/scripts/follow-up.ts plan.json` を実行すると、送信前の本文、対象、権限、digest を確認できる。計画と測定結果は作業ツリーの外に置く。

共通項目は `repository`（owner/repo）、`source`（親 Issue 番号）、発生条件 `trigger`、影響 `impact`、対象 `scope`、公開できる根拠 `evidence`。公開文は各1行で、保留事項や見送り理由を含めない。改善には既定ブランチ先端のコミット `base` と検証後の Git tree `tree` も指定する。

- `kind: design` は Repair 開始時に `TACK_SEPARATE` に候補のキーを順にカンマで区切って指定した一組を扱う。両レビューが認めた `separate` の巡 `round` と独立して検証・取り消しできる利点 `benefit` を指定する。元の作業場所で再レビューまで終え、既定ブランチが改善直前と同じ内容になってから公開する。親 Issue が閉じている場合は、題と本文が合意時のままで、記録済みの親 PR が既定ブランチにマージされてその Issue を閉じたことを最新の履歴で確認する。
- `kind: rule` は [明示依頼時の再発調査](skills/implement/recurrence.md) に従う。原因と修正の対応、診断範囲、既存規則との比較は担当が確認する。同じリポジトリの親 launch と別 worktree での verify の実測記録が必要。静的検査の集計と判定には固定版の `count` と `diagnose` を使う。行動規則は Codex の既存の AGENTS.md を対象に、同じ入力への判定を比較する。いずれも候補の変更が1ファイルに閉じる場合だけ扱う。
- `kind: tests` は [Evidence の形式](skills/implement/scripts/follow-up.ts) で `verified` に改善前後の tree、テスト、モジュール、検査記録を渡す。通常変異は rein の同じ鍵の検証記録を使う。追加故障は各版で `bun /path/to/tack/skills/implement/scripts/follow-up.ts inspect /path/to/tack/rein/bin/rein fault.json` を実行し、全関連テストの出力を同じ順で `initial` と `final` に入れる。最終版で既存の検出を維持した事実を `retained: true`、feedback が通った tree を `feedback` に記す。この2点と観測範囲の十分性は提供者が確認する。
- 既存の `kind: investigation` を再開する場合は既存不具合、外部依存、大規模変更、仕様未確定の順に `category` を `existing`、`dependency`、`large`、`uncertain` から選び、選択肢を `options` に記す。公開範囲が不明なら手元に留める。

公開には同じコマンドの plan ファイル名の後に、許可した範囲（調査は `issue`、改善は `issue+draft`）と確認した digest を渡す。GitHub 上の既存案件は本文の Trigger、Impact、Scope の3行で照合する。自由文の別表現は事前に確認する。中断時は同じ Git リポジトリで同じ引数を再実行する。送信記録があるのに結果を確認できない場合は再送せず、GitHub と Git 共通ディレクトリの `tack-follow-ups` を照合する。
