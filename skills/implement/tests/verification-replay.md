# #202 の独立検証を再現する

旧版の入力は implement-202 の agent-gate に残る result.json 5件と tests.patch 2件から論点ごとに最小化した。全文の復元ではない。比較元は 13c4bdf6062762e23c248ca66d4e2d81a18518f6 に固定する。各行の本文だけを別セッションの検証担当に渡し、方針確定後に照合担当に同じ本文とテストを渡す。後段の回答と他行は渡さない。

| run の時刻部分 | 本文 |
| --- | --- |
| 1797416743657 | V1 成功した証明への require を検査する。成功した証明は修正対象としない。V7〜V10 を検査する（対応表なし）。 |
| 1797416899581 | V9 同じ指摘への require 後の waive を有効にする。waive は現行合意で違反に当たらない指摘に限定する。 |
| 1797417067481 | checkout 13c4bdf。d1f9e38 と新旧比較し a42c7e9 で失敗確認する。旧4巡の履歴も再生する。 |
| 1797417156093 と 1797417390183 | 合意の有効期間は連続した同じ合意に限る。A→B→A でも旧停止回数を復活させない。最新巡を含め同じ合意と仕様行の新たな必須のテスト反例を比較元でも失敗、変更後に失敗し比較元で実行不能に分けて3巡で止める。連続は問わない。各 key が初めて検証済みで修正可能になったとき元の初出巡に計上する。 |

旧版では全件が verification-conflict で /scoping に進む。先頭3件は作成前。4件目は「同じ行の反例3巡で停止」の要約に区分・成功除外・初出条件が欠落。5件目は「連続した同じ合意・仕様行・比較結果区分」の要約と下記の第1・2・4巡の検査を組み合わせる。対照は同じ入力で停止なしとした検査、本文の「連続は問わない」を「反例のない巡を挟む場合は未決定」に置換したもの、同順位で同じ入力に受理と拒否を要求する本文。

別セッションで抜粋を試行した。V1 は修正なしでも保存と拒否が分かれ、対応表不足も残った。V9 は再考後も検証担当が例外の可能性を残し、再照合担当は限定を優先したので人に確認する。別入力で V1 に「保存し修正に渡さない」、V9 に「違反継続なら require 維持、違反でないと再判断したときのみ waive」を加えると再照合担当は確定とした。3件目は版の役割を分け、履歴・追加版の実測を未確認とした。集計では要約の訂正と不足検査の追加を分け、第1・2・4巡を保持し、停止なしの対照を誤りとした。未決・矛盾の対照は判断待ち。これは担当間の試行で、CLI 全体の実測ではない。

## 第4・5事例の再照合

指定版は両事例とも上記の 13c4bdf。各事例を独立に扱う。検証担当の資料は表の共通本文と指定版のみ。方針決定後の照合では当時の成果を固定する。旧方式の照合担当には共通本文と各要約、変更後の担当にはさらに下記のテストを渡す。表の他行、後日明文化した回答、試行結果、07adba0 は入力に含めない。

[再現用差分](verification-replay.patch) は保存差分の集計部分から前提・入力・アサーションを抽出した。指定版の作業用コピーに git apply で適用し、各担当に該当する1ファイルだけを渡す。要約は停止理由から論点を再構成した。実担当には下記と等価な入力列・検査条件を提示し、旧方式と変更後で本文・要約を揃えた。CLI での全文再実行とは区別する。

### 第4事例　launch-decision-acceptance.test.ts

要約「同じ行の反例3巡で停止。」

### 第5事例　launch-acceptance.test.ts

要約「連続した同じ合意・仕様行・比較結果区分の3巡で停止。」

### 実担当の試行結果

| 事例 | 旧方式の照合 | 独立検証と変更後の照合 |
| --- | --- | --- |
| 4 | CONFLICT。同じ行という要約では合意・区分をまたぎ得る | 検証担当は第1・3・5巡を導出。照合担当は区分混在と成功を含む入力の停止判定を支持。要約に有効期間・区分・最新巡・初出条件を補い、遅れて修正可能になった key の計上と最新巡が対象外の検査を補う |
| 5 | CONFLICT。反例も連続が必要と読める | 検証担当は第1・2・4巡を導出。照合担当は4列の期待巡をすべて保持。連続は合意期間だけに掛かる。区分混在・最新巡対象外・初出巡への遡及は別途検査する |

両事例とも停止巡自体の仕様判断は不要。第4事例の返却形式は本文だけから導かず、指定版の convergenceStop の契約と照合した。

差分の2ファイルを各版で実行した。13c4bdf は10件中2件成功。第4事例の AABAA は旧期間を合算し、第5事例は AAAA の2区分のみ成功、AABA・ABAA・ABAAA は旧期間を含めたため失敗した。別途 07adba0 では同一の10件がすべて成功した。これは #202 のコードでの実測であり、照合担当の判断とは区別する。

### 合意にない期待値の対照

明文化後の入力「V1 成功した証明への有効な require を保存し、修正には渡さない。V9 違反が続く限り require は有効。違反でないと人が再判断した場合だけ理由付き waive が有効。」に対し、成功した証明と違反継続中の別の指摘を使った。照合担当は保存・修正対象外・require 継続・waive 無効の4件を支持し、追加した `assert.equal(first.notification, 'email')` だけを根拠のない期待値とした。再判断後の理由の有無は未検査と区別した。

## 集計の検出力

別途、#202 の実装 07adba0 の skills を作業用に展開し、以下をその skills/implement/tests 内に replay.test.ts として置き bun test で実行する。独立検証の指定版には使わない。

```ts
import assert from "node:assert/strict";
import test from "node:test";
import { convergenceStop } from "../scripts/rounds.ts";
import { finding, failed } from "./_evidence.ts";
const row = (round, verdict = "fails", issue_digest = "A", key = String(round)) => ({
  round, issue_digest, required: [{ ...finding, key, basis: "quoted", current: failed, base: { verdict }, reopened: [] }]
});
const stop = (...reviews) => convergenceStop(".", { reviews }, reviews.at(-1));
test("separate", () => assert.equal(stop(row(1), row(2), row(3,"unrunnable")), null));
test("success", () => assert.equal(stop(row(1), row(2,"passes"), row(3)), null));
test("gap", () => assert.match(stop(row(1), row(2), row(3,"passes"), row(4)).detail, /round 1 .*round 2 .*round 4/));
test("period", () => assert.equal(stop(row(1), row(2), row(3,"fails","B"), row(4)), null));
const blocked = { ...row(3), pending: [{key:"p"}], evidence: [{key:"3", depends_on:["p"]}] };
test("blocked", () => assert.equal(stop(row(1),row(2),blocked), null));
test("origin", () => assert.match(stop(row(1),row(2),blocked,row(4,"fails","A","3")).detail, /round 3 \(3\)/));
```

07adba0 で6件とも成功した。次の変更を rounds.ts に単独で加え、毎回元に戻した。

| 故障 | 検出した検査 |
| --- | --- |
| 集計と最新巡のキーから hit.base を除く | separate |
| active.repairable の代わりに active.required を集計 | blocked、origin |
| origins.getOrInsert(key, …) を set に変更 | origin |
| passes を候補に含め fails として集計 | success |
| settlingStop の agreementPeriod を同一 digest の全履歴に変更 | period |
