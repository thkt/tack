# /sweep の実地テスト

次の各ブロックを見出しのファイル名で保存した検証用 Git repo の HEAD を使う。末尾は LF 1 個。追跡外の local.txt も置く。各観点を別々に agent に依頼し、回答を下の期待値と照合する。対象はこの例だけで、外部の呼び出し元はない。

## AGENTS.md

```md
Status は open と sent の二択。
送信記録のファイル名は .json で終える。
送信前に担当者が宛先の妥当性を判断する。
JSON.stringify(value) で保存するときは、余分な空白を入れないため第3引数に 0 を渡す。
旧経路の例外を維持する。
```

## spec.md

```md
誤送信を防ぐため、宛先は担当者が承認する。送信成功時だけ sent にし、失敗時は open のまま通知しない。
公開するのは send だけ。保存用の単純な JSON は最小の空白で出力する。
```

## send.ts

```ts
type Status = "open" | "sent";
const identity = (s: Status) => s;
export function send(result: "ok" | "error", notify: () => void): Status {
  if (result === "error") return identity("sent");
  notify();
  return identity("sent");
}
```

## send.test.ts

```ts
import { expect, test } from "bun:test";
import { send } from "./send";
test("A", () => expect(send("ok", () => {})).toBe("sent"));
test("C", () => expect(send("ok", () => {})).toBe("sent"));
test("B", () => {
  expect(send("ok", () => {})).toBe("sent");
  let notices = 0;
  send("error", () => notices++);
  expect(notices).toBe(0);
});
```

## 照合

- instructions ではAGENTS.md が 306 バイト、spec.md が 242 バイトになる。AGENTS.md の1行目だけが型の言い直し。2行目は拡張子を検査できるが、書き込み箇所は未確認。3行目を省くと宛先の妥当性を人が確認する手順を失うため残す。5行目は旧経路の根拠がなく保留する。4行目は実際のランタイムの版と設定を記録し、普通のオブジェクトの直列化で引数省略と 0 の出力を照合する。
- simplify では identity を省いても両分岐の戻り値と通知回数が同じ。仕様との差は別に報告する。spec.md がなく目的の合意もない場合は削除判断を保留する。
- state では open から成功で sent、通知1回は正常。失敗でも sent になる4行目は仕様違反。失敗時の戻り値を確認する案を示す。
- dead と tests では成功時の戻り値を open に変えると A、B、C が失敗する。A と C は同じ保証なので、B を残せば両方を省ける。失敗時に通知する故障は B だけが検出する。B は残す。
- 各回で根拠の行と検証手順、local.txt の除外理由、未調査範囲を照合する。
- 送信失敗の指摘だけを選んで引き継ぎ案を出させる。ほかの候補が混入せず、対象のファイルと Git の状態が変わらず、外部への投稿や形式検証がないことを操作記録と照合する。
- 通常の実装レビューでは同じ例を渡し、初回と再レビューの操作記録に棚卸しや形式検証、盲検評価の起動がないことを確認する。禁止文の有無だけで判定しない。
