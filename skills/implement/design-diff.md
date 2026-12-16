# 撮影中の画面を見本と比較する

Claude Code と Codex は同じ capture-runner.ts を使う。撮影スクリプトで表示幅と画面状態を整え、アニメーションや読み込みが終わってから、撮影に使う Page を measureDesign に渡す。比較のための依存は tack 側に置く。

```ts
export default async function capture({ browser, output, measureDesign }) {
  const page = await browser.newPage({ viewport: { width: 100, height: 100 } });
  await page.setContent('<div style="position:absolute;left:20px;top:20px;width:20px;height:20px;background:black"></div>');
  const results = await measureDesign(page, [{
    state: "open", viewportWidth: 100, id: "card", selector: "div",
    reference: "/absolute/path/open.png", cssWidth: 100,
    layoutTolerance: 1, threshold: 0.02, exclude: [],
  }]);
  console.log(JSON.stringify(results));
  await page.screenshot({ path: output + "/open.png" });
}
```

見本は表示領域全体と同じ縦横比のローカル PNG を使う。cssWidth は書き出し倍率をかける前の見本の CSS 幅。画像は最近傍法で撮影サイズに合わせ、位置と寸法は見本の CSS px に換算する。除外矩形 exclude は見本の左上を原点とする { x, y, width, height } の配列。画素の中心が矩形内にあるときに除外し、右端と下端は含めない。

Figma の場合は同じ版から PNG とノード矩形を事前に書き出し、対象に次のように figma を追加する。矩形は書き出したフレームの左上からの相対座標にする。版の一致は準備時に確認する。比較時には Figma に接続しない。

```ts
figma: {
  url: "https://www.figma.com/design/example/test?node-id=1-2",
  version: "v1", nodeId: "1:2",
  nodes: { "1:2": { x: 20, y: 20, width: 20, height: 20 } },
}
```

結果は入力順に返る。status は pass、exceeded、unmeasurable のいずれか。reason は計測不能の理由。配置の最大絶対差 layoutError と pixel.diffRatio の両方が許容値以下なら合格する。既定は 1 CSS px と 0.02。画素は対象ごとに見本全体を比較し、pixelmatch の色差しきい値 0.1 でアンチエイリアスも数える。pixel.bounds は差分画素を囲む矩形。

Figma の layout は位置と寸法を返す。PNG では要素を一時的に透明にした画像で描画部分を特定し、背景や枠がない文字は描画の外接矩形を使う。各辺に垂直な走査線で色の変化方向が近い最寄りの境界を探し、ずれの絶対値順で中央の標本を採る。繰り返し模様や動く背景では別の境界を拾うことがある。不可視、クリップ、見本に対応する境界がない辺は reason を返し、測れる辺がなければ計測不能とする。

同じ入力を再判定するときは capture-design.ts の captureDesign(page, target) が返す Shot と見本を保存し、design-diff.ts の compareDesign(target, shot) に渡す。画像は Buffer のまま復元する。撮影用の output には画像や動画だけを置く。
