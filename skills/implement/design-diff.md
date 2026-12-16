# 撮影中の画面を見本と比較する

撮影スクリプトで画面状態ごとに `measureDesign` を呼ぶ。`prepare` で対象画面を開き、操作やデータの読み込みが終わるまで待つ。

```ts
export default async function capture({ measureDesign }) {
  await measureDesign({
    state: "open", viewport: { width: 100, height: 100 },
    prepare: page => page.setContent('<div style="position:absolute;left:20px;top:20px;width:20px;height:20px;background:black"></div>'),
    targets: [{ id: "card", selector: "div", reference: "/absolute/path/open.png", cssWidth: 100 }],
  });
}
```

- `reference` は表示領域と同じ縦横比のローカル PNG、`cssWidth` は書き出し倍率をかける前の見本の CSS 幅。
- 必要に応じて対象ごとに `layoutTolerance`（CSS px）、`threshold`（画素差分率）、`exclude`（見本左上を原点とする CSS px の矩形配列）を指定する。
- Figma では同じ版の PNG とノード矩形を用意する。対象の `figma` に `url`、`version`、`nodeId`、ID ごとの `nodes`（各矩形は `{ x, y, width, height }`）を渡す。キャンバス座標なら書き出しフレームの左上を `frameOrigin: { x, y }` に指定する。フレーム相対座標なら省略する。
