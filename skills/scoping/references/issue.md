# Issue への反映

合意した要求を Issue へ公開・更新するときに使う。下書きの保存を公開許可に読み替えない。

1. 対象を照合する。`git remote get-url origin` と `git remote get-url --push origin` で、取得先と push 先を読む。`gh repo view --json nameWithOwner,defaultBranchRef,viewerPermission` の repo と照合する。`gh api user --jq .login` の主体も照合し、不一致や権限不足を解消する。`/implement` は、remote `origin` と、gh が返す default branch を使う。Issue URL の repo を数字だけに変えて別 repo へ流用しない。
2. `gh issue list --repo OWNER/REPO --state all --search '関連語'` と候補本文で重複を調べる。指定された Issue は `gh issue view NUMBER --repo OWNER/REPO --json title,body,state,url,comments` で読む。コメントだけにある決定は本文に反映する。重複候補の範囲が異なれば統合しない。
3. [prose.md](../../_lib/prose.md) に沿い、目的・範囲・完了条件・合意の根拠・対象 repo のセットアップと検証方法を Markdown 下書きにまとめる。実装の細部や試行管理は含めない。
   - 前提は [verification.md](verification.md) § 前提の実地検証に従って試し、結果を記す。必要媒体と保存先は [capture.md](../../implement/references/capture.md) の表で対象 repo に合わせる。
   - [sufficiency.md](sufficiency.md) § 対象 repo の方針が課す手順に従い、手順・判定・実行できない手順の扱いを本文に書く。
   - 実装・検証・PR 本文作成に必要な判断は公開前に人と合意して本文に書く。未解決事項と次の判断を明示し、未合意を合意としない。先送りできるのは draft PR 公開後で足りる判断に限る。重要なら理由・再判断の条件・判断する人を記す。
4. 下書きを要求・合意・根拠と照合し、抜け・矛盾・曖昧さを解消する。必要な独立評価と人の合意へつなぐ。
5. 公開直前に対象と gh の主体・権限を再照合する。既存 Issue なら最新本文を読み、既存要求・他担当の内容を保持する。§ title の種別の接頭辞に従って題を決める。
   - この skill のディレクトリで `scripts/verify-issue.ts --draft "TITLE" BODY_FILE` を実行する。題の種別か本文の検査が失敗したら公開しない。
   - 新規は `gh issue create --repo OWNER/REPO --title "TITLE" --body-file BODY_FILE` で作成する。更新を依頼された既存 Issue は `gh issue edit NUMBER --repo OWNER/REPO --body-file BODY_FILE` で反映し、接頭辞を補う場合だけ `--title "TITLE"` を付ける。
6. この skill のディレクトリから `scripts/verify-issue.ts OWNER/REPO ISSUE_URL "TITLE" BODY_FILE` で公開先・URL・タイトル・本文を照合する。一致すると URL と状態が返る。一致した下書きで決定・合意範囲・根拠・未解決事項を確認する。

公開できても、CLOSED の Issue や、どこかの節やコメントに未合意・先送りが残る Issue は `/implement` に渡せない。OPEN で、題と本文だけで実装・検証できるかを確かめる。

通信断・読み取りエラー・不一致なら、再試行前に一覧と本文で実状態を確認する。確認できなければ公開完了とせず、本文・判明した状態・残る確認を引き継ぐ。権限不足なら本文を保持し必要な対応を伝える。

本文の不足・不一致は要求・合意・根拠と照合して修正し、再度読み戻す。判断を左右する不足は sufficiency.md に戻す。

Issue URL と合意範囲を報告する。

## title の種別の接頭辞

`/implement` は title の接頭辞だけから branch の type を決め、接頭辞のない Issue では `issue-untyped` で止まる。種別は次の表で 1 つ選ぶ。

| 接頭辞      | 使うとき                                               |
| ----------- | ------------------------------------------------------ |
| `[Bug]`     | 既存のコードが要求と違う結果を返すことを直す           |
| `[Feature]` | 利用者か AI agent から見た振る舞いを足す、または変える |
| `[Docs]`    | 文書だけを変える                                       |
| `[Chore]`   | 設定、依存、削除、保守。振る舞いを足さない             |
