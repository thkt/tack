# AGENTS.md

## 変更後の確認

コードやテストを変更したら、commitする前と、作業を終える前に`bun run check:feedback`を実行する。失敗したら診断を読んで直し、成功するまで再実行する。assuranceのテストや、影響を判断できない変更では`bun run check`も実行する。`check:feedback`の成功を全体checkの成功として報告しない。

## コードのコメント

コードにコメントを書かない。意図は、名前、型、テストの名前で示す。テストが確かめることは、テストの名前に書く。経緯は、commitとPRに書く。

例外は、ちょうど次の3つである。

- shebangと、linterか型の検査へのdirective。`/// <reference types="node" />`がその例である
- thktがPRで認めた、`why-not:`か`source:`で始まる1行のコメント。`why-not:`は、コード、名前、テストの名前では示せない、禁止の理由だけを書く。`source:`は、`rules/development/SOURCING.md`が求める出典のURLだけを書く
- `scripts/feedback-loop/`の下のfile。thkt/feedback-loopが生成するので、直接は編集しない
