# 撮影した画面を見本と比較する

撮影ランナーから受け取った `measureDesign` を画面状態・表示幅ごとに呼ぶ。`prepare` で対象画面を開き、比較したい状態になるまで操作やデータの読み込みを待つ。

- 見本には表示領域と同じ縦横比のローカル PNG を使う。`cssWidth` は書き出し倍率をかける前の幅を CSS px で指定する。
- 対象ごとに要素を一意に特定できるセレクタを選ぶ。配置の許容値は CSS px、画素差分の許容値は比率で指定する。除外矩形は見本の左上を原点とする CSS px で指定する。
- Figma では同じ版から PNG とノード矩形を書き出し、ノード ID とセレクタを対応づける。矩形がキャンバス座標なら、書き出したフレームの左上を `frameOrigin` に指定する。フレーム相対座標なら省略する。

入力の型は [DesignScene](scripts/capture-design.ts) と [Target](scripts/design-diff.ts)、呼び出し例は [撮影ランナーのテスト](tests/design-diff.test.ts) を参照する。
