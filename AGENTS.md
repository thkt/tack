# AGENTS.md

## コードのコメント

コードにコメントを書かない。意図は、名前、型、テストの名前で示す。テストが確かめることは、テストの名前に書く。経緯は、commitとPRに書く。

例外は、ちょうど次の3つである。

- shebangと、linterか型の検査へのdirective。`/// <reference types="node" />`がその例である
- thktがPRで認めた、`why-not:`か`source:`で始まる1行のコメント。`why-not:`は、コード、名前、テストの名前では示せない、禁止の理由だけを書く。`source:`は、`rules/development/SOURCING.md`が求める出典のURLだけを書く
- `scripts/rein/`の下のfile。thkt/reinが生成するので、直接は編集しない
