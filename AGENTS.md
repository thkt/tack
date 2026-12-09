# AGENTS.md

## 生成されるfile

`scripts/rein/`の下のfileは、thkt/reinが生成するので、直接は編集しない。

## テストの実行

テストを1ファイルだけ実行するときは、`bun run test:file ./<path>`を使う。`bun test <path>`を直接実行すると、bunの既定の5秒を超えたテストが時間切れで落ちる。

timeoutの値は`package.json`の`test`と`test:file`、`.rein.json`の`testArgs`の3か所にある。値を変えるときは、3か所をそろえる。
