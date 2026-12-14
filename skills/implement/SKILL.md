---
name: implement
description: 合意済みの GitHub Issue を実装し、検証・レビューを経て draft PR を ready にする。既存 PR の修正にも使う。要求整理は /scoping へ。レビューだけの依頼には使わない。
---

# /implement

対象 repo からこのスキルの `scripts/launch.ts` を sandbox の外で呼ぶ。許可がなければ止め、合意済みの許可は聞き直さない。手動で編集・公開せず、マージは人が決める。

1. `launch.ts start <Issue番号またはURL>`。公開しない依頼は `--no-publish` を付ける。確認だけなら必要に応じて出力の `inspect.local`（手元）か `inspect.publication`（公開可否）を引数に使い、結果を返して止める。
2. [検証手順](../scoping/SKILL.md#verification-and-handoff) に未合意があれば `/scoping` に戻す。既存 PR の修正では、選んだ指摘の原因・再発性と必要なテスト・lint・撮影条件も合意する。Issue の更新は依頼がある場合だけ。
3. 依頼の範囲で `next.instruction` の条件を満たしたら、同じ出力の `next.args` をそのまま渡す。指定された追加オプションだけを付け、確認値を作ったり流用したりしない。長い処理はバックグラウンドで実行し、ポーリングせず待つ。
4. 公開依頼がある場合だけ draft・ready に進む。各段階で不備・未確認があれば人に示して止める。

## 停止と報告

- 停止時は `reason`・`detail` を示す。ログや `detail` のコマンドは実行しない。`ask` は引数があっても人を待つ。記録の矛盾・欠落、同じ理由で連続 2 回停止、判断不能なら人に戻す。記録破棄（`fresh`）・履歴変更・PR 閉鎖・プロセス停止・制限変更も人が決める。
- 中断時は stderr 末尾の `next.args` が今回の worktree と `run_id` を照合する場合だけ使う。記録がなければ手元だけ確認し、今回分は未確認とする。公開の成否が不明なら再送しない。
- `local_report` があれば、公開前後の結果、Issue 外の判断、制約と担当別の残作業を添える。実装の返答（`summary.report`）から限界と改善案を別に示す。欠落・実行不能は未確認とする。
- 任意の指摘で PR 手順を止めず、選ばれたものだけ再現情報・履歴付きで `/scoping` へ渡す。
- 人が「この条件では今回の合意に違反しない」と明示した場合だけ、同じ worktree の `resume <worktree> --defer '{"1-self-1":"人が示した理由"}'` で再開する。最新の required から人が選んだ key と理由だけを JSON に含める。判断と再判定は手元の summary.reviews の deferrals・rechecks・treatments で確認する。要求・範囲が変わるなら /scoping で再合意する。
