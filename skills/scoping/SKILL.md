---
name: scoping
description: 要求・完了条件・検証方法を整理し、合意した範囲を GitHub Issue にする。合意済み Issue の実装には使わない (/implement)。要求整理、実装範囲の整理、完了条件、合意を Issue にする依頼で使う。
---

# /scoping - 要求と実装範囲の整理

要求・完了条件・検証方法と合意範囲を整理し、実装へ引き継げる Issue を作る。商品実装や `/implement` の起動はこの呼び出しに含めない。

確認できる事実は調査し、ユーザーにしか分からない事実や未確定の意図は早めに質問する。人の判断が必要な質問は回答を待って依存する作業を止め、独立した調査は続ける。スキルの一般的な進め方よりユーザーの明示指示を優先する。指示文を理由に確認や停止が必要な場合は、実際に読んだ文書のパスと該当文を示し、明示された条件と自分の解釈を区別する。

## Phase 1: 入口

この skill は、依頼本文か Issue 番号を受け取る。対象 repo の指定がなければ現在のリポジトリを使い、元の依頼がなければ利用者に何を実現したいかを尋ねる。指定された Issue・設計案・既存の合意と、今回に関係する README・開発方針を確認し、合意済みのことを聞き直さない。小さな変更と文書変更も対象に含める。中断・担当交代では Issue・下書きの決定と不足を、現在のコードと要求に照らして再開する。

## Phase 2: 判断

1. slug は依頼の語から小文字とハイフンで作る。過去の調査は `scripts/find-prior-research.ts <slug> docs/research research .claude/workspace/research` で探す。path は、この `SKILL.md` のある directory からの相対である。`shared` が 2 以上か `slug_words` と等しい候補を読み、今回への適用条件を確かめる。それ以外の候補は読まない。選んだ過去の調査を現行コード・合意と照合する。文書が無くても調査を続ける。
2. [references/sufficiency.md](references/sufficiency.md) を先頭から最後まで読む。次に決めることを定め、その表の 7 つの問いで根拠・代替案・不確実さ・権限を確認する。事実で解ける不足は調べる。
3. Issue へ書く主張のうち、「存在しない」「唯一である」「網羅している」と述べるものと、この session で実行していない外部の挙動を前提とするものへ、[references/verification.md](references/verification.md) の検証を当てる。既存のコードが要求と違う結果を返すことを直す要求で根本原因を確かめたときは、[references/verification.md](references/verification.md) § Same-origin sweep を当てる。公開する Issue が実装に前提を課すときは、[references/verification.md](references/verification.md) § 前提の実地検証を当てる。
4. 実行をまたいで残る状態を足すか変える要求と、並んで動く 2 つ以上の実行が同じ状態を読み書きする要求では、設計について人に承認を求める前に、[references/sufficiency.md](references/sufficiency.md) § 状態を持つ仕組みの要求 の手順で独立評価を済ませる。
5. 意図・優先順位・許容範囲・権限が未確定なら、利用者に選択肢と影響を示して質問する。仮説を先頭の選択肢に置く。判断を左右する根拠が変わったら再評価する。
6. 既存の資料では判断できず、観測結果で方針が変わる場合だけ [references/experiment.md](references/experiment.md) の小さな実験を検討する。

## Phase 3: 成果物

目的・範囲・完了条件・検証方法、合意と未解決事項を Issue または下書きにまとめる。再利用する根拠や長い検証結果が必要な場合だけ、[references/session.md](references/session.md) の保存と引き継ぎを行う。判断が固まったら [DOCUMENTS.md](../../rules/conventions/DOCUMENTS.md) § 読む・残すで `rules/` への影響を確かめる。判断記録が要るなら `/dr` の MADR テンプレートを使う。

要求の抜け・矛盾・曖昧さと、合意・根拠との一致を確認する。矛盾か偏りが残るときはこの作業に関わっていない agent による独立評価を行い、結果の通知を待ってから成果物を確定する。Phase 2 で独立評価を済ませた下書きは、その後に設計を変えていなければ、ここでもう一度評価しない。行わなかったときは未実施と記録する。

「案だけ」「公開しない」の指定ではローカル下書きまでに留める。Issue の公開・更新が依頼範囲にある場合だけ [references/issue.md](references/issue.md) の手順を使い、対象・主体・権限と公開後の本文・URL を確認する。スキルの選択や下書きの保存を公開許可に読み替えない。

完了時に Issue または下書き、合意範囲、必要な報告の版と共有状態、残る判断を伝え、実装へ引き継ぐ。
