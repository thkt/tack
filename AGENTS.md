# AGENTS.md

## 生成されるfile

`scripts/rein/`の下のfileは、thkt/reinが生成するので、直接は編集しない。

## 変更の後の検査

コードかテストを変えたら、作業を終える前に `bun run check:feedback` を走らせる。落ちたら、診断を読んで原因を直し、通るまで走らせ直す。assurance のテストと、影響の範囲を判断できない変更では、`bun run check` も走らせる。`check:feedback` が通ったことを、全体の check が通ったとして報告しない。

## テストの実行

テストを1ファイルだけ実行するときは、`bun run test:file ./<path>`を使う。`bun test <path>`を直接実行すると、bunの既定の5秒を超えたテストが時間切れで落ちる。

timeoutの値は`package.json`の`test`と`test:file`、`.rein.json`の`testArgs`の3か所にある。値を変えるときは、3か所をそろえる。
