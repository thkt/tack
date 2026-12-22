# 個人設定の移行と任意の hook

[通常の導入](../README.md#導入と起動)ではどちらも不要。以下は tack のルートで行う。個人の [Claude Code 設定](../global/settings.json) は利用者固有のパスと権限を含む。プロジェクトの既定値としてコピーしない。

## 既存設定の確認・移行・復元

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

旧 `repos.local.md` は参照しない。既存のファイルはそのまま Git 管理外に保つ。

## コミット前後の hook を登録する

[固定版の Rein を初期化](development.md#rein-で検査する)してから clone ごとに登録する。Rein プラグインや setup-rein は不要。対象の `.rein.json` と package.json の `check:feedback` があるディレクトリで、そのプロジェクトのスクリプト（独自の静的検査を含む）を実行する。対象のコードを実行するので信頼できる repo に限る。hook は PATH の先頭に固定版の rein/bin を置く。対象が独自の実行ファイルや node_modules/.bin を優先する場合は対象のスクリプトも確認する。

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

### 登録と動作確認

1. ホストと個人の設定で既存の Rein プラグイン、旧 hook、手動の `check:feedback` を確認する。候補の診断は文字列照合のため、設定元と有効状態も調べる。tack だけで重複を解消できないときは追加しない。
2. 候補の Node.js と tack の絶対パス、判定処理、`--hook` を確認する。新規の Codex 設定なら `mkdir -p .codex && cp -n "$backup/codex.json" .codex/hooks.json`。既存設定は別名で退避し、該当イベントに必要な項目だけを追加する。リンク先が不明なら書き込まない。旧登録は置き換える。移転時は再生成・再承認する。
3. Claude Code は候補の `enabledPlugins` にある `setup-rein@rein` と `rein@rein` の false も反映する。別の repo と `claude plugin list --json` を比較し、tack だけで無効になったことを確認する。agy では `tack-rein` キーを追加する。
4. 承認後、使い捨ての tack と子の両方に変更を置く。子の `check:feedback` だけが作業場所を記録して失敗するようにして、agent に `git -C repos/app commit -m probe` を単独で実行させる。子だけが1回記録され、子の HEAD が動かないことを確かめる。成功に戻して同じ内容の事後検査が増えないことも確認する。
5. 元に戻すときはホストを終了する。新規ファイルは候補と一致する場合だけ別名で退避する。既存設定は追加分だけを除き、他の変更がなければ退避した原本に戻す。Claude Code の上書きも元に戻し、再起動して実行先と回数を確認する。

### hook の限界と復旧

- 直接の commit は tack 直下から `git -C repos/app commit` を単独で実行する。同じ検査対象ファイルにステージ済みと未ステージの変更が混在すると拒否される。別ファイルに残る未ステージの変更は検査に含まれる。
- スクリプト経由の commit は事後検査で失敗しても残る。初回の移動や別端末での commit は reflog から識別できず、通知が欠けたり別の SHA が含まれたりする。対象・実行記録・承認が不明なら子の SHA と内容を確認し、子で `bun run check:feedback`（npm なら `npm run check:feedback`）を実行する。
- 固定版や Bun が見つからない場合は `git -C rein status` で変更を確認して[初期化手順](development.md#rein-で検査する)に戻る。復旧と commit は別々に行う。Node.js を起動できなければ通常の端末でローカル設定を退避し、候補を再生成する。
- 通常の端末、未承認の hook、`commitHook: false` のディレクトリは対象外。agy は異常終了や時間切れでも止まらない場合がある。`launch.ts` が別 worktree で行う Git 操作には[実装の最終検査](development.md#実装の最終検査)を使う。
