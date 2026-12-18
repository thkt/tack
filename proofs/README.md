# launch の状態と検証範囲

`bun run check` は通常テストと fast-check を実行する。`bun run check:proofs` は elan の Lean 4.36.0 で [Boundaries.lean](Boundaries.lean)、[Launch.lean](Launch.lean)、[Review.lean](Review.lean) を検査し、[再開判定](verify-launch.ts)・撮影の再利用判定と [再検査](../skills/implement/tests/launch-invariants.test.ts) でモデルの出力を実装と照合する。Lean の既定バージョンを変える必要はない。

## 機能モデルごとの検証

`bun run check:proofs --list` で一覧を表示する。例えば `bun run check:proofs check session` は検査履歴と実装セッションを照合する。引数なしで全モデルを検証する。Lean は選択したモデルを含むファイル全体を検査し、実装との照合は指定したモデルに絞る。通常の結合テスト全体は `bun run check` で実行する。

| 指定名 | モデルの入力と決定 | 実装との照合 |
| --- | --- | --- |
| relations | 3 指摘の状態、直接依存、重複の統合と分離から修正対象を求める | TypeScript 単独で 345,600 通りの通常実行と保存後の再開を照合する |
| verification | 訂正後の比較元が不変で非ゼロ終了・対象ケース0件が続いた場合だけ未実行のまま再照合へ進む。疑義・異議・再考済み・テスト有無で再考か停止か受理かを判定。合意の一致、テスト限定、差分の反映済み・適用可否から合流方法を決定 | 各16 通り。Git の適用結果は結合テストで確認 |
| session | ID と完了時刻の有無から実装状態と再開可能な ID を決定 | 4 状態入力を 35 通りの記録で確認 |
| check | 末尾の判定、終了コード、対象 tree から失敗・認証・停止を決定 | 324 履歴 × 必須か任意 × 自動か手動、fast-check 1,000 履歴 |
| usage | 観測ごとに累計の最大値を更新し、増分だけを加算 | 0〜3 の 3 回の観測全 64 列、3 項目の fast-check 1,000 列 |
| budget | 完了・停止の優先、20 操作の上限、連続する同一操作の停止 | 初回 8 通りと 1〜20 操作後の各 48 通り、計 968 通り |
| convergence | 巡番号の整合性と同じ仕様行の反例が再発した場合の停止 | 巡番号 781 列。4 巡の履歴、比較元の結果、引用、証明の種類、再掲の有無など 4,096 通り |
| resume | 再開時の操作、停止、完了 | 通常 32,768 通り × 2 形式と合流 1,024 通りで 66,560 件 |
| capture | 再利用、再撮影、再レビュー、撮影番号 | 実ファイル 512 通り、遷移 1,536 通り × 2 形式、fast-check 2,000 組 |
| stack | 親コミットと前回公開点から積み直しを決定 | Git の履歴 14 通り |
| restrictions | 3 制約の欠落、真偽、型不正を判別 | 保存記録 64 通り |
| review | 指摘の重複を消費し、再検査で解消・継続・判定不能に分類 | 出現順の列挙、再検査 57,600 件 |
| ci | 各検査の結果と終了状態から通過を決定 | 432 通り |
| pull | PR の所有元・番号・URL・open を照合 | 16 通り |
| holders | 読めない保持記録の優先順 | fast-check 100 組、Lean で最小性と順序独立性を証明 |
| boundaries | シェル、子プロセス、片付け、HEAD、パス移動、保持記録 | この指定は Boundaries.lean の証明のみ |

Lean の定理は抽象化した入力に対して成立する。TypeScript との一致を確認した範囲は右列の入力に限る。例えば session の時刻は文字列かどうかだけを判定し、日時の妥当性は検証しない。

### 検査が任意でも停止する場合

`failure_persists` での「未実行」は履歴に要素を追加しないことを表す。失敗の後に未知の判定を書き足す場合には適用できない。`unknown_after_failure` が示すとおり、末尾が未知なら直近の失敗も成功の証拠も得られない。修正前はこの履歴で他の条件が揃うと検査任意の `nextOf` が完了を返した。`unknown_stops` はこの場合に先に停止することを証明する。[公開の結合テスト](../skills/implement/tests/launch-publishable.test.ts) は停止後も元の記録を読めることを検査する。

末尾が `passed` でも終了コードが数値の 0 でなければ、`check-unverified` で止める。`inconsistent_pass_stops` は検査の必須・任意や先行履歴にかかわらず停止することを示す。Lean では終了コードの欠落を none で表す。結合テストでは null、キー欠落、文字列の "0" も区別して検査する。履歴がなければ任意検査は省略できる。必須検査では引き続きレビュー対象の tree と一致する成功記録が必要になる。

## 再開するときの判定順

[rounds.ts](../skills/implement/scripts/rounds.ts) の `nextOf` は保存記録を読み直して次の操作を一つ選ぶ。操作の結果を記録すると、成功時や自動復旧できる失敗時は先頭へ戻る。

### 自動実行の上限

```mermaid
flowchart LR
  A[自動実行を開始] --> B[今回の操作数を 0 にする]
  B --> C{次の判定}
  C -->|完了か停止| D[その結果を返す]
  C -->|操作あり| E{20 操作済み}
  E -->|はい| F[step-limit で人に確認]
  F -->|承認後に resume| B
  E -->|いいえ| G{直前と同じ操作}
  G -->|はい| H[no-progress で停止]
  G -->|いいえ| I[実行して 1 操作記録]
  I -->|継続可能| C
  I -->|復旧できない失敗| D
```

上限は 1 回の `runRounds` に適用する。実装・再読・続行・撮影・レビュー・修正をそれぞれ 1 操作と数える。並行する 2 件のレビューを合わせて 1 操作とする。20 操作目で完了したら成功する。次の操作があれば `ask` と再開引数を返す。人の承認を待つ責任は [呼び出し側](../skills/implement/SKILL.md) にあり、CLI が承認者を認証する仕組みはない。既存の [実行タイマー](../skills/implement/scripts/launch.ts) は別に働く。

`Budget.advance_iff` は任意の計画と残り操作数について、次が操作なら残りが正で、かつ初回か直前と異なる場合に限り 1 操作以上進むことを示す。`completion_first` と `stop_first` は残り操作数にかかわらず元の完了・停止を優先する。実装の照合では、初回は次の 8 判定、以後は直前の操作 6 種と次の 8 判定を組み合わせる。

### 反例の繰り返し

```mermaid
flowchart TD
  A{直前の修正に変更がなく指摘が再掲された} -->|はい| B[disagreement]
  A -->|いいえ| C{同じ未解決期間の同じキーを既に2巡で修正担当へ渡した}
  C -->|はい| D[not-converging]
  C -->|いいえ| E{最新の巡に新しい反例がある}
  E -->|いいえ| F[repair]
  E -->|はい| G{連続した同じ合意、仕様行、比較元の結果で過去 2 巡以上に反例}
  G -->|はい| H[not-settling]
  G -->|いいえ| F
```

`Convergence.third_iff` は対象の反例が最新の巡にあり、それを含めた該当巡が 3 以上の場合だけ停止することを示す。検証済みで修正可能になった反例を初出巡に計上する。過去だけで 3 巡に達していても停止しない。比較元で実行不能なら現在の tree での失敗も必要になる。照合では各過去巡に同じ行の指摘を 2 件入れ、各巡の寄与が 1 以下であることも確認する。指摘キーと引用行の正規化、複数行が同時に該当するときの優先順位は結合テストで確認する。

### 巡番号の整合性

[レビューの書き込み](../skills/implement/scripts/rounds.ts) は履歴の長さに 1 を足して巡番号を発行する。以前は `[1, 1, 2]` の 3 記録を 3 巡と数えた。`duplicate_round_counterexample` は、記録数だけで判定すると番号が 2 種類しかなくても反例の停止条件が成立することを示す。

現在は履歴が未作成か空なら開始でき、各記録の番号が先頭から 1、2、3 と続く場合だけ次の判定に進む。番号の欠落・重複・逆順・文字列や配列以外の履歴は `review-inconsistent` で自動進行と公開を止める。番号の振り直しは行わない。`resume <worktree> --inspect local` で保存済みの記録を確認できる。

`Convergence.unique_rounds` は連番に重複がないこと、`append_round` は履歴に 1 件追加して連番になるための必要十分条件、`invalid_order_stops` は不整合があれば他の判定によらず停止することを示す。0〜4 の番号から作る長さ 0〜4 の全 781 列で Lean と実装を照合する。型不正と欠落は別に検査する。[結合テスト](../skills/implement/tests/launch-publishable.test.ts) では停止時に制約を指定しても記録が変わらず、履歴を読み出せることを確認する。

### 次の操作

```mermaid
flowchart TD
  A{準備済み} -->|いいえ| X[停止]
  A -->|はい| V{レビュー履歴は未作成または 1 からの連番}
  V -->|いいえ| X
  V -->|はい| Q{最終判定に不正値または必須件数との矛盾}
  Q -->|あり| X
  Q -->|なし| U{検査履歴の形式不正、末尾の判定不明、成功と終了コードの矛盾のいずれか}
  U -->|はい| X
  U -->|いいえ| B{実装完了}
  B -->|いいえ| I[implement]
  B -->|はい| C{合意した Issue を既読}
  C -->|いいえ| R[reread]
  C -->|はい| D{直近の検査が失敗}
  D -->|はい| E{自動実行で再試行済みかコマンド消失}
  E -->|はい| X
  E -->|いいえ| K[continue]
  D -->|いいえ| F{同じ tree と Issue の未修正レビュー}
  F -->|いいえ| G{作業完了}
  G -->|いいえ| K
  G -->|はい| H{撮影の状態}
  H -->|必要| T[capture]
  H -->|同じ条件で失敗| K
  H -->|不要か再利用可| V[review]
  F -->|はい| J{必須指摘が残る}
  J -->|はい| N{収束しない兆候}
  N -->|あり| X
  N -->|なし| P[repair]
  J -->|いいえ| M{撮影不要か同じ撮影番号}
  M -->|いいえ| G
  M -->|はい| L{Issue と必須検査を再確認}
  L -->|失敗| X
  L -->|成功| Z[手元の判定完了]
```

図では読み取り失敗、同じ未完了 tree での再続行、同じ失敗撮影への再続行を省いた。いずれも停止する。公開判定中に再利用する媒体が壊れていれば停止する。自動実行では撮り直す。

### 撮影とレビューの対応

```mermaid
flowchart TD
  A[撮影が必要] --> B{直近の成功記録が同じ tree・スクリプト・Issue に対応}
  B -->|いいえ| C[撮影または失敗の復旧へ]
  B -->|はい| D{正の安全な整数の番号・終了コード 0・媒体の検証に合格}
  D -->|いいえ| E[公開判定は invalid-capture で停止]
  E -->|自動実行で復旧| F[撮影履歴にもレビュー履歴にもない番号で再撮影]
  F -->|成功| G[新しい番号で再レビュー]
  D -->|はい| H{現在のレビューが同じ番号を記録}
  H -->|いいえ| G
  H -->|はい| I[Issue と必須検査を確認]
  G -->|受理| I
```

作業が完了し、実装の再読や再検査、必須指摘への対応が残っていない場合を示す。撮影番号の欠落や終了コードの不整合だけでは記録を書き換えない。inspect は従来どおり読み取れる。撮影に成功していても、レビュー側の番号だけが欠落・不一致ならその撮影を再レビューする。

## 指摘の扱い

[treatments.ts](../skills/implement/scripts/treatments.ts) は新規指摘を判定する。現在の証明が通れば引用があっても対象外。そうでなければ有効な引用、比較元との差、変更範囲内の一致の順に調べる。必須になるのは quoted・proven・in-scope の三つ。

```mermaid
flowchart LR
  A[前巡の必須指摘] --> B{再実行対象}
  B -->|いいえ| V{片方でも open}
  B -->|はい| C{現在の証明}
  C -->|通過| F[解消]
  C -->|実行不能| V
  C -->|テスト失敗| O[継続]
  C -->|AST 一致| S{残存条件}
  S -->|範囲を取得不能| V
  S -->|該当| O
  S -->|なし| F
  V -->|はい| O
  V -->|いいえ| F
```

[rechecks.ts](../skills/implement/scripts/rechecks.ts) は以前失敗した test と ast-grep を再実行する。Issue が変わり引用が残っていれば両レビューに委ねる。範囲付きの AST 指摘は範囲内または比較元を超える一致が残れば継続する。範囲なしで前回に超過があった場合は今回の超過、それ以外は今回の一致の有無を見る。

## 変更行に重なる関数

[scope.ts](../skills/implement/scripts/scope.ts) は変更行自体を含め、次の方法でレビュー範囲を広げる。削除だけの差分では削除位置の前後にまたがる関数を候補にする。

```mermaid
flowchart LR
  A[候補を開始バイト順に並べる] --> B{次の候補があるか}
  B -->|なし| C[今の関数を含める]
  B -->|あり| D{次の開始が今の終了より前か}
  D -->|はい・入れ子| E[外側を除く]
  D -->|いいえ・隣接| C
```

[Review.lean](Review.lean) の `innermost_iff` は、開始位置が狭義昇順で、後続の半開区間が空でなく、今の区間に含まれるか離れているとき、直後との比較で残ることと内側に候補がないことが同値だと示す。Git の差分解析と ast-grep が返す区間の妥当性は証明の前提。[launch-scope.test.ts](../skills/implement/tests/launch-scope.test.ts) は実際の Git と ast-grep で、同じ行で接する関数、終了位置が同じ親子、走査順の逆転を検査する。

### 旧実装で残った変異の内訳

| 対象 | 旧実装に変異を再適用してテストで検出 | 書き換えで除去 | 時間切れの原因を除去 |
| --- | ---: | ---: | ---: |
| Git の引用とパス接頭辞 | 7 | 7 | 0 |
| 差分の行数、削除、ファイルの切り替え | 10 | 2 | 2 |
| ソースの拡張子と走査対象 | 5 | 0 | 0 |
| 関数の境界と選択 | 5 | 1 | 0 |
| Git の起動と失敗 | 1 | 1 | 0 |

Git の接頭辞は固定し、リネーム検出を無効にしている。引用符の両端の重複判定と任意の接頭辞を取り除く正規表現を省いた。ファイルごとに差分を解析し、未設定のパスと二重の存在確認をなくした。同じ行数の関数から一つを選ぶ比較と標準入出力の明示指定も廃止した。時間切れはループの比較を反転すると削除時に、増分を反転すると追加時に終了しなくなるため。現在は行数分の添字を列挙する。

`bun run mutation skills/implement/scripts/scope.ts` の再検査では204件中200件をテストが検出し、残る4件は型検査で失敗した。実装変更により変異の集合も変わるため、この結果は旧41件すべてをテストで検出したことを意味しない。

## 何を証明したか

| 実装と前提 | Lean で成立する性質 | 実装の確認方法 |
| --- | --- | --- |
| [proof.ts](../skills/implement/scripts/proof.ts) の file と text の組を一つのキーとする | [introduced_eq_byPrefix](Review.lean) は任意長のキー列で、各位置より前の同じキーの出現数が比較元の件数以上のときだけその位置を残した列と introduced の出力が一致することを示す。ordered は順序の保存、multiplicity はキーごとの件数差（下限 0）を示す | [TypeScript のテスト](../skills/implement/tests/launch-invariants.test.ts) は同じ条件で期待値を計算し、3 種類の指摘から作る長さ 3 以下の全 1,600 組と fast-check 2,000 組で返り値全体を照合する。Lean のキー列に含まれない行番号も、比較元が A 1 件のとき、A₁ B₂ A₅ なら 2・5 行目、A₁ A₅ なら 5 行目が残ることを確認する |
| 再検査で現在の証明が失敗 | fixed_iff と fallback_iff。解消と判定不能の必要十分条件 | 7 ビットの順は test、範囲付き、範囲取得失敗、範囲内あり、以前の超過、現在の超過、現在の一致あり。全 128 行を生成し、具体例から到達する 64 行を照合。通過・実行不能を含む総数は 57,600 件 |
| 新規指摘の証明、引用、変更範囲 | quoted_iff、proof_iff、scope_iff。必須にする各根拠の必要十分条件。範囲取得失敗は範囲内の証拠なしとする | launch-treatments と launch-scope |
| 再検査で判定済みのキーが確定 | partition と disjoint。自動判定と両レビューへの委託の間でキーに漏れも重複もない | launch-rechecks |
| 通常の再開。明示的な fresh は除く | pinned、mismatch、finished_iff。保存済み provider を維持し、相違時は停止。完了は空白でない ID と文字列の at が揃った場合だけ | launch-implement、launch-codex、launch-agy |
| 以前のキーが一意で両者の回答が揃う | closed_iff。再検査で解消、または判定を委ねた両者が open 以外のときだけ解消 | launch-rechecks と launch-review |
| 最終レビューの required が配列 | inconsistent_iff と conflict_stops。判定の欠落は許容し、不正値や件数との矛盾は他の操作より先に停止する | launch-publishable で旧記録、不正値、両方向の矛盾、実行手順が空、inspect で読み取り可能、記録の不変を確認 |
| 各操作と次の判定が戻る | Budget.bounded と exhausted_at_limit。任意の操作列で上限を守り、上限停止時の操作数はちょうど上限。completion_first と alternating_limit で完了の優先と交互実行の停止を確認 | [launch-run](../skills/implement/tests/launch-run.test.ts) で 4 巡目の受理、10 巡目までの指摘キー、再開後の残り 2 操作と 11 巡目の受理を確認 |
| 準備済みで各観測が固定 | done_iff と failed_retry_iff。手元の完了条件と検査失敗後の自動続行条件 | launch-run と launch-check。inspectTree は reviewOrContinue に委ねる分岐全体 |
| [check.ts](../skills/implement/scripts/check.ts) の有効な tree を正の番号で表す | only_last、failed_iff、prefix_irrelevant。末尾だけで失敗と認証を判定。failure_excludes_certificate と unique_tree。失敗時は認証できず、同じ履歴で認証できる tree は高々一つ | fast-check 1,000 履歴と lockfile を消す 3 ケース |
| [codex-child.ts](../skills/implement/scripts/codex-child.ts) の単一スレッド、非負の安全な整数 | usage_accounting と usage_over_turns。各項目の差分累計と初期値の和は全観測の最大値 | fast-check 1,000 列。並行した書き込み、異なるスレッドの合計は対象外 |
| [capture.ts](../skills/implement/scripts/capture.ts) の照合結果を真偽値とする | reuse_iff。記録・tree・読める同一スクリプト・Issue・成功・正の安全な整数の番号・終了コード 0・媒体検証が揃うときだけ再利用 | 実ファイルを使い 512 通りを Lean と照合。[launch-media](../skills/implement/tests/launch-media.test.ts) で公開拒否・inspect・再撮影・再レビュー・公開判定の回復を確認 |
| 撮影番号とレビュー済み番号の有効な要素の合計件数が上限未満 | Capture.first_free_spec、fresh、recapture_requires_review。最大値の次、既に上限なら最小の空き番号を発行し、古いレビューと一致しない | fast-check 2,000 組。上限は Number.MAX_SAFE_INTEGER。既存記録の改ざんで過去の番号の対応自体が失われた場合や同時書き込みは対象外 |
| 撮影方針と作業状態が確定し、実装・既読・検査・指摘に未処理なし | Capture.complete_iff、failed_once、invalid_blocks、different_requires_review。撮影失敗の再試行、媒体破損、別番号での完了を制約 | nextOf で 1,536 通り × 2 形式を照合 |
| [launch-state.ts](../skills/implement/scripts/launch-state.ts) の未コミット変更がない場合 | first_commit と after_publish。初回は親が base 一つ、公開後は公開済み HEAD または親が公開済み commit 一つ | launch-worktree-state |
| [launch.ts](../skills/implement/scripts/launch.ts) と [publish.ts](../skills/implement/scripts/publish.ts) | no_implicit_release と ready_requires_all。明示解除なしで禁止を解除できない。draft の CI 通過には取得成功と空でない全件 pass が必要 | launch-workflow と launch-ready |

`bun run check:proofs resume` の出力は `nextOf: 66560 transitions agree with Lean`。撮影判定も含む全体実行では 1,536 通り × 2 形式を加え、69,632 件になる。

- 通常の再開は準備済みで作業完了の worktree に固定する。下表の最終判定 4 種と 13 条件の 32,768 通りを、合意のダイジェストが変わる場合と同じ本文で世代が変わる場合の 2 形式で照合する。操作名・停止・完了を比較し、停止理由と保存記録は結合テストで確認する。
- `Verification.resumeJoin` は撮影不要・レビュー前に固定し、10 条件の全 1,024 通りを照合する。下位ビットから順に、合意の既読、保存した操作の有効性、修正か続行か、合流検査の失敗、独立検証の受理、合流の証拠、合流の世代一致、実装回答の処理待ち、現在の作業ツリーと合流記録の `tree` の一致、`verification.seal` と合流記録の `seal` の一致を表す。再照合待ちで合流の証拠が残る矛盾した記録も含む。
- 合流検査の失敗から `continue` に進むには世代と `seal` の一致が必要で、`tree` の一致は問わない。合流成功から `review` に進むには 3 項目すべての一致が必要になる。先行する操作がなく、古い `seal` の合流記録が残っている場合は、成否にかかわらず `integrate` に戻る。
- 処理待ちの実装回答がある場合、`implement` は保存回答を再利用できる。操作名だけでは担当の再起動を判別できないため、[再照合担当が非ゼロ終了する復旧テスト](../skills/implement/tests/verification-no-response.test.ts) も実行し、再開後まで実装担当の起動が 1 回であることを確認する。模擬担当を使うこのテストは Lean の件数に含めない。

| ビット | 下位から順に表す観測 |
| --- | --- |
| 0、14 | 14 が 0 なら 0 番ビットで rejected と accepted、14 が 1 ならキー欠落と不正値（null）を切り替える |
| 1〜3 | 実装完了、合意版を既読、検査失敗 |
| 4〜7 | 自動実行、直近の検査が continue、検査コマンドあり、レビューと tree が一致 |
| 8〜10 | 必須指摘あり、同じ内容が 3 巡、撮影不要 |
| 11〜13 | Issue が合意版と一致、検査必須、検査対象と tree が一致 |

上の表では撮影が必要な場合は初回撮影とし、レビュー後の修正履歴は空とする。別に、撮影不要・同番号・別番号・未撮影・破損・失敗の 6 状態で、tree 一致、Issue 版一致、修正済み、自動実行、作業完了、読取不能、未完了のまま同じ tree、同じ撮影に対する続行済みの 8 条件を変える。こちらは停止理由も比較する。通常の再開と撮影の 2 表は合計 34,304 行で、各行を 2 形式で照合する。合流の 1,024 行は各行を 1 回だけ照合する。

撮影の再利用は別に、撮影必須フラグと reuse_iff の 8 条件を変えて照合する。実際のスクリプトと PNG ヘッダーを含むテスト用バイト列を一時領域に置き、記録のハッシュを変えて媒体の不一致を作る。画像のデコードや表示内容の保証は含まない。再開判定で Git、Issue、検査コマンド、撮影状態の読み取りを置き換えるのは独立プロセス内だけ。その他の対応は上表の前提を人が確認する。Lean は TypeScript、Git、GitHub、ファイルシステム、外部エージェントの実行自体を検証しない。

## 反例と境界

- **同じ撮影番号という比較だけでは不十分だった。** 撮影側の n とレビュー側の capture を両方消すと、両方 undefined のため修正前の publishable が成功した。終了コードが 1 で outcome が passed の撮影も再利用できた。現在は両方とも拒否する。番号の発行時にレビュー履歴を無視する変更は、seed 312 で撮影番号列が空、レビュー番号列が [1] の反例に縮小する。終了コードの検査を外すと再利用表の 382 行目（0 始まり）、番号一致の条件を反転すると再開判定の 16643 行目（0 始まり）で不一致になる。

- **直前の操作との比較だけでは循環を止められない。** 毎巡で前回の指摘を解消し、別のキーで新たな指摘を出す。変更を伴い、同じ仕様行に対する反例を繰り返さなければ、3 巡連続のキーや同一仕様行の反復による停止にも当たらない。alternating_counterexample が示すこの経路も、現在は 21 操作目の前に止まる。人が繰り返し再開した場合の総操作数や、最終的な受理は保証しない。
- **改行で連結したキーは一意でない。** file と text がそれぞれ `("a\nb", "c")` と `("a", "b\nc")` のときに衝突する。実装は JSON 配列を使う。テスト側は各項目を直接比較する。実装を改行連結に変えると seed 144 で再現する。
- **手元の完了だけでは公開できない。** 公開禁止、HEAD とレビュー済み tree の不一致、remote・権限・PR・本文の不一致などを別に確認する。既に ready の PR は切り替えを行わず、CI や添付を再確認しない。
- **保存済みの判定と必須指摘は独立に壊れ得る。** [テスト用の committed()](../skills/implement/tests/_launch-fixture.ts) で最終レビューの verdict だけを rejected に書き換え、required を空配列のままにすると、修正前の publishable が成功した。通常の review は必須指摘数から判定を作るが、読み取り時の nextOf は件数だけを使っていた。現在は逆方向の矛盾も review-inconsistent で止める。判定が欠けた旧記録の扱いは維持した。実際に PR は送信していない。
- **コメント中の削除語で誤検出していた。** [rm-to-trash.ts](../hooks/rm-to-trash.ts) に `{"tool_input":{"command":"echo hello # ; rm example"}}` を渡すと修正前は deny が返った。現在は引用・エスケープ・コメントを出現順に処理し、次の改行を残す。`echo $(pwd)#suffix; rm x` のような単語内の # はコメントを開始しない。

## 周辺の契約

[Boundaries.lean](Boundaries.lean) では外部からの観測を固定して次の性質を検証する。

| 対象 | 条件と結論 |
| --- | --- |
| [削除フック](../hooks/rm-to-trash.ts) | ignored_until_newline、preserves_next_line、no_comment_identity。コメント開始を識別済みのトークン列で、改行までの内容を無視し、次行とコメントのない列を保つ。引用とエスケープの識別は [テスト](../hooks/tests/rm-to-trash.test.ts) で確認。シェルの展開やヒアドキュメント全体の解釈は対象外 |
| [scoping](../skills/scoping/scripts/verify-issue.ts) | verified_iff と stale_blocks。対象・保存時の観測・編集条件が揃い、送信と読み戻しが成功した場合だけ確認済みになる。観測の不一致は送信前に止まる。送信後の確認失敗から未送信とは推論できない |
| [sweep](../skills/sweep/scripts/inspect.ts) | exclusion_monotone。ファイルと親の列を固定すると、除外を増やして候補が増えることはない |
| [一時領域](../skills/_lib/sweep-temp-dirs.ts) | replacement_blocks。所有権などが合っても、掃除時に観測した識別子が記録と違えば対象外。確認から削除までの同時変更はモデル外 |
| [fetch](../skills/use-cli-scout/scripts/fetch.ts) | partial_iff。応答の解析と保存が成功する前提で、部分取得は終了値 1 かつ空でない本文の場合に限る |
| [thread](../skills/use-cli-scout/scripts/thread.ts) | same_author。著者の確定後、元の列にあり著者が等しい投稿だけが残る。ID や URL から著者を決める部分は対象外 |

## 専用プロセスグループの寿命

[撮影・検査・証明の共通処理](../skills/implement/scripts/capture.ts) が起動したグループだけを対象とする。終了コードは先頭プロセスのものを使う。別のセッションに移った子は、このグループに届くシグナルの対象外。

```mermaid
stateDiagram-v2
    [*] --> 起動
    起動 --> 実行中: グループ番号を記録
    起動 --> 強制終了: 記録失敗
    実行中 --> 強制終了: 先頭が終了（成功を含む）
    実行中 --> 終了待ち: 時間切れでグループに SIGTERM
    終了待ち --> 強制終了: 先頭が終了または2秒経過
    実行中 --> 強制終了: launch が TERM・INT・HUP を受信
    終了待ち --> 強制終了: launch が TERM・INT・HUP を受信
    強制終了 --> [*]: グループに SIGKILL を送信
    実行中 --> 再開時に確認: launch 自体が SIGKILL で終了
    再開時に確認 --> 書き込み停止: 記録したグループが生存
    書き込み停止 --> 再開時に確認: 再試行
    再開時に確認 --> [*]: 生存なし
```

[中断処理](../skills/implement/scripts/launch.ts) は SIGKILL を捕捉できない。[次回の書き込み](../skills/implement/scripts/holders.ts) は残存を検出すると child-left-running で止まる。古い番号だけで別のプロセスを終了させない。起動から番号記録までの強制終了、番号の再利用、OS がシグナルを拒否した場合は停止を保証できない。出力の回収は先頭終了またはタイムアウト後の強制終了から最長 2 秒で打ち切る。送信と実際の消滅には時間差がある。

[撮影](../skills/implement/tests/launch-capture.test.ts) と [npm・Bun の検査](../skills/implement/tests/launch-check.test.ts) では標準出力と標準エラーを閉じた子の消滅を、[証明](../skills/implement/tests/proof.test.ts) では孫プロセスが判定後にファイルを作れないことを確かめる。別途、execute から runInGroup でシグナルを無視するシェルと sleep を起動し、launch 側だけに SIGTERM・SIGINT・SIGHUP を個別に送った。いずれも終了コード 143、標準出力は空で、専用グループは消滅した。

### モデルと観測

[Lifecycle](Boundaries.lean) の定理ごとに、実装への適用条件を示す。

- **exclusive と simultaneous_refusal** — 各参加者が自分の記録を公開してから他者を調べ、解放まで記録が見えるなら、許可された 2 者の作業区間は重ならない。全員が拒否される順序もある。手元で 4 個の Bun プロセスを同じ空のディレクトリで待ち合わせ、全員が hold の結果を書き終えるまで release を遅らせた。30 回中 29 回は 1 者が進み、1 回は全員が busy だった。列挙漏れや外部からの記録削除はモデル外。
- **no_partial_read** — 一時ファイルの作成や中断が公開先を変えず、完成した内容だけを一度に置換するなら、観測値は初期値か置換済みの値になる。[保存テスト](../skills/implement/tests/launch-common.test.ts) で書き込み量を制限すると、直接書き込みでは 4096 バイトで JSON が途切れた。[同じディレクトリでの置換](../skills/implement/scripts/launch-state.ts) 後は失敗時に旧版が読め、成功前に開いた読者も旧版を最後まで読める。電源断時の永続性、強制終了後の一時ファイル回収、ハードリンクや ACL の維持は保証しない。
- **exact_targets と late_child** — 到達可能なグループの一覧を与えると、対象は番号が 1 より大きく起動元と異なるものに限る。観測後に分離した子は一覧から漏れ得る。[エージェントの強制終了](../skills/implement/scripts/claude-child.ts) では先に管理対象のグループを停止してから ps を取る。[テスト](../skills/implement/tests/claude-child.test.ts) では観測直後に子を作る競合を再現し、生成した 2,000 個の親子関係を正順・逆順で照合する。既に分離した子がさらに子を作る場合や ps の失敗までは保証しない。
- **displayed_iff** — デコード、選択された添付、可視性、不透明度の全条件を要求する。[Chromium テスト](../skills/implement/tests/rendered-media.test.ts) では透明な親、ID の末尾に別文字を付けた URL、srcset や動画の別ソースが選択された場合を拒否する。選択された URL の確認を外すと末尾に -other を付けた例が通る。ローカルで応答を差し替えており、実際の GitHub の画面や他要素による遮蔽は未検証。
- **削除フックの字句判定** — 行継続で分割した rm を見落とし、エスケープされた区切りの後では誤検出していた。コメントの有無を変えた 2,000 組を通常テストで照合する。別途、削除の代わりに無害なコマンドを置いて Bash の実行結果と設定済みフックの判定を比較し、行継続とエスケープを組み合わせた 108 例で一致した。任意のシェル構文に対する保証はない。

## 排他記録を操作できる期間

[hold](../skills/implement/scripts/holders.ts) は作業場所ごとにプロセス番号で記録を区別する。以前の exclusive は異なる記録が互いに見えることが前提だった。同一プロセスから二度取得すると同じ名前の記録が上書きされる反例があった。さらに解放後に最初の started を呼ぶと、次の所有者の action が review から implement に戻った。

```mermaid
stateDiagram-v2
    [*] --> 空き
    空き --> 確認中: 自分の子一覧を排他的に作成して所有者を記録
    確認中 --> 空き: 他者と競合し自分の記録を解放
    確認中 --> 取得済み: 競合なし
    取得済み --> 取得済み: 同じプロセスから再取得すると busy
    取得済み --> 空き: release
    空き --> 空き: 解放済みの通知を無視
    取得済み --> 取得済み: 以前の所有者の通知を無視
```

- [Boundaries.lean](Boundaries.lean) の acquire_iff_free と duplicate_keeps_owner は、他の競合や入出力失敗がない単一の枠で、空きのときだけ取得でき、再取得は所有者を変えないことを示す。released_stays_free と stale_notifications は、解放後の通知列が任意の長さでも、記録を復活させず、別の所有者を変更しないことを示す。
- モデルの handle は取得ごとに異なる値で、実装では各呼び出しが独立に保持する active に対応する。group は通知による更新の抽象化で、実際の子一覧や生存判定はモデル外。[回帰テスト](../skills/implement/tests/launch-common.test.ts) は同じ PID を使い、fast-check で 100 列の通知を生成し、各操作後に所有者と子一覧のファイル内容を比較する。
- 子一覧の作成後、所有者の記録前に強制終了すると、子一覧だけが残り得る。同じ PID で再度作成しようとしたときは既存ファイルを上書きせず holder-write-failed で停止する。PID の再利用や外部からの記録削除を自動判別する保証はない。

## 中断時の一時領域

[終了処理](../skills/implement/scripts/launch.ts) は先に専用グループへシグナルを送り、次に [作成時の登録簿](../skills/_lib/sweep-temp-dirs.ts) にある一時領域を個別に片付ける。従来の証明用・スキーマ用の一覧には媒体用が載らなかった。[テスト](../skills/implement/tests/sweep-temp-dirs.test.ts) では先頭のディレクトリを削除不能にし、管理対象の再試行記録ができ、後続の媒体用が消えることを確認する。登録時と識別子が違うものは処理しない。SIGKILL や再試行記録の書き込み自体の失敗までは回収できない。

[Cleanup](Boundaries.lean) の exact_attempts は、登録時と現在の識別子が一致する項目だけが削除試行に現れることを示す。failure_does_not_skip_tail は任意の位置で失敗しても、その後の試行列が単独で処理した場合と一致することを示す。入出力ごとの成功・失敗は外から与える。削除に入る前に登録を取り消す実装なので、失敗したものの再試行は別の sweep が担う。

## パス取得とテストの速度

- [gateLocation](../skills/_lib/gate_record.ts) は通常、作業ツリーのルートと記録先を一度の git rev-parse で取得する。出力をちょうど 2 行に分けられなければ個別に問い合わせる。[サブディレクトリからのテスト](../skills/_lib/tests/git-repo.test.ts) は空白と改行を含むルートで実際のパスを検証する。先頭 2 行だけを採用する変更で改行の例が失敗する。
- [一時領域のテスト](../skills/implement/tests/temp-dir-cleanup.test.ts) はリポジトリ直下と skills/implement の両方から、並列化しない子プロセスで agree と body を各 1 件実行する。両方の成功と launch-* の残数 0 を確認する。後片付けを無効にすると残数の検査に失敗する。この子プロセスでは両ファイルの全ケースを再実行しない。通常の bun run test では両ファイルの全件と、各プロバイダーの後片付けを引き続き検証する。

### 2026-12-14 の実測

比較元は同日の今回の変更直前の作業ツリー（931 件）。同一マシン、Bun 1.4.5、同一の依存関係で測定した。全体は各 1 回で、外部負荷やキャッシュを固定していない。短縮率を今後の実行時間の保証には使わない。

| 測定対象 | 変更前 | 変更後 | 測定方法 |
| --- | ---: | ---: | --- |
| 全体 | 547.85 秒 | 314.18 秒 | /usr/bin/time -p bun run test の real。並列数 4、60 ファイル。変更後は 934 件 |
| 一時領域を検査する 2 件 | 217.40 秒 | 6.04 秒 | 全体実行ログ中の対象 2 件の時間の合計。子プロセスで再実行する件数を減らした。並列の全体時間から直接差し引けない |
| 同一の agree と body 各 1 件 | 3.057 秒 | 2.792 秒 | 下のコマンドの経過時間。前後の順を交互に入れ替えて各 6 回の中央値 |
| gateLocation 40 回 | 555.52 ms | 294.06 ms | 同一のリポジトリ直下で戻り値を比較。各 1 回の準備実行後、前後の順を交互に入れ替えて各 8 回の中央値 |

```sh
bun test -t '^(agree on an unchanged Issue|body on an accepted and committed worktree)' ./skills/implement/tests/launch-agree.test.ts ./skills/implement/tests/launch-body.test.ts
```

同一の 2 件の実測は変更前 2.846〜3.724 秒、変更後 2.674〜3.487 秒で範囲が重なる。変更後が速い組は 6 組中 4 組。gateLocation は 8 組すべてで変更後が速かった。

## コミットの形と HEAD の再確認

[作業ツリーの判定](../skills/implement/scripts/launch-state.ts) で、未コミットの変更や読み取り失敗がないとき、直近の公開コミットがあればそれを積み先にする。まだ公開していなければ合意した base を使う。[自動実行](../skills/implement/scripts/rounds.ts) は、履歴を積み直す必要があるかをこの判定から受け取る。実際に履歴を変更した後は状態を読み直す。

```mermaid
flowchart TD
  A[作業ツリーを読む] --> B{未コミットまたは読取不能}
  B -->|はい| C[積み直さない]
  B -->|いいえ| D{HEAD が公開済みの先端と等しい}
  D -->|はい| E[完了]
  D -->|いいえ| F{親が積み先ただ一つ}
  F -->|はい| E
  F -->|いいえ| G{HEAD が積み先そのもの}
  G -->|はい| H[変更未確定]
  G -->|いいえ| I[Issue の再確認後に積み直す]
  I --> A
```

[Stack](Launch.lean) の done_iff と restack_iff は任意の親リストで完了・積み直しの必要十分条件を示す。merge_needs_restack は積み先から動いたマージコミット、published_stays_done は公開済みの先端を扱う。ルート、子、孫、分岐、親の順を変えたマージを含む 7 コミットを一時リポジトリに作り、公開前後で計 14 通りを [TypeScript](verify-launch.ts) と照合する。全コミットのファイル内容は同じ。最初の親だけで完了とする変更を加えると、公開済みの先端を第 1 親に持つマージで不一致になる。

### 観測できた変化と見落とし

- [レビュー](../skills/implement/tests/launch-review.test.ts) では以前、symbolic-ref の失敗を detached HEAD と解釈していた。毎回失敗させると、同じコミットのまま別ブランチに切り替えたり、ブランチから離れたりしても受理できた。現在はコミットと参照名を一度の rev-parse で取得し、形式を確認する。確認できない場合は worktree-unreadable で止まる。
- [ready](../skills/implement/tests/ready-head-during-facts.test.ts) では、リポジトリ照会後だけの確認では CI 中や最後の PR 照会中のローカル HEAD 変更を見落とした。現在は draft を切り替える直前にも公開コミットと比較する。検証専用の呼び出しにも適用する。テストは実際の Git と模擬の gh を使う。
- [Head](Boundaries.lean) の unchanged_iff、unreadable_blocks、branch_change_blocks はレビュー時の観測列について、switch_iff と early_check_insufficient は切り替え判断に必要な条件について示す。Git と GitHub が一つのトランザクションであるとは仮定しない。intervening_move は観測の間に移動して元に戻る反例。最後の観測から外部操作までに起きる変更も検出できない。

### 重いテストで共有するもの

[公開後の追加コミット](../skills/implement/tests/_launch-fixture.ts) は初期状態を一度だけ作り、テストごとに作業ツリー、Git の記録、模擬コマンドの出力を複製する。[分離の検査](../skills/implement/tests/fixture-copy.test.ts) では最初の複製を変更し、他の複製に影響しないことを調べる。[自動実行テスト](../skills/implement/tests/launch-run.test.ts) では同じ操作列を使って費用・進捗・報告・子への引数を確認する。4、11 巡目の受理は最後まで実行し、20 操作目で完了する場合は budget で確認する。

[プロバイダーの一時領域](../skills/implement/tests/_session-fixture.ts) は各ファイルの実行中だけ TMPDIR を分け、終了フックで残存を検査する。従来は別プロセスで各ファイルを全件再実行していた。新しい確認の時点はプロセス終了前で、終了フックより後で作られるものは検査しない。Codex 用ディレクトリの削除を無効にすると、テスト本体が成功してもフックのエラーで終了値が 1 になる。

### 同じ重いケースの比較（2026-12-14、934 件の作業ツリーからの変更）

Bun 1.4.5、macOS arm64。同じマシン上の変更前後のコピーで、下記の各コマンドを 4 組ずつ実行した。奇数組は変更前を先にし、偶数組は変更後を先にした。毎回新規プロセスを使い、終了値と成功したテスト名の一致を確認した。値はプロセス起動を含む秒数。両方とも 4 組すべてで変更後が短かった。

| 対象 | 変更前の 4 回 | 変更後の 4 回 | 中央値の変化 |
| --- | --- | --- | --- |
| 公開済みコミットの上に積んだ変更の判定 8 件 | 24.918、20.872、19.516、17.674 | 13.634、14.470、10.585、10.364 | 20.194 → 12.109 秒（40.0% 短縮） |
| 10 巡目に受理する自動実行 1 件 | 11.766、12.134、10.873、6.546 | 10.375、10.099、7.074、5.877 | 11.320 → 8.587 秒（24.1% 短縮） |

```sh
bun test -t '^publishable on a stacked commit' ./skills/implement/tests/launch-publishable.test.ts
bun test -t '^run with a new key each round accepts at round 10,' ./skills/implement/tests/launch-run.test.ts
```

[通常テスト](../package.json) は Bun の --timings に [60 ファイルの所要時間](../test-timings.json) を渡す。初期値は順序変更前の並列実行ログから各ファイルのテスト時間を合算したミリ秒の概算で、下限は 1 ms。ファイルの選別や合否の判定には使わない。手元では未登録ファイルが先に実行されたため、最も重いものだけ登録する案をやめた。計測値は通常実行で書き換えない。更新するときはリポジトリ直下で `bun test --parallel=4 --timings=./test-timings.json --update-timings ./skills ./hooks` を実行し、対象ファイル一覧と差分を確認できる。

件数の変化は、自動実行の重複する 9 件をほかのシナリオに統合、掃除の 3 件を終了フックへ移動、HEAD 関連 4 件と複製の独立性 1 件を追加した結果。ファイル数は 60 のまま。

同じ `/usr/bin/time -p bun run test` の全体計測は以下の通り。各条件 1 回で外部負荷を固定していない。最終設定では最初の成功ログが自動実行テストになったが、全体の経過時間は変更前とほぼ同じだった。特定の実行順が常に速いとは言えない。

| 条件 | 成功数 | 経過秒 | user + sys 秒 |
| --- | ---: | ---: | ---: |
| 今回の変更前 | 934 | 379.34 | 519.57 |
| 実装とテストを変更、順序指定なし | 927 | 459.87 | 493.06 |
| 重い 12 ファイルだけ所要時間を指定 | 927 | 208.09 | 412.95 |
| 最終設定、全 60 ファイルの所要時間を指定 | 927 | 381.07 | 492.61 |

## 保存した制約を読み込む条件

[launchOf](../skills/implement/scripts/launch-state.ts) は no_publish、check_required、capture_required に同じ規則を適用する。従来は撮影だけ厳密に true と一致するかを見ていた。受理済みで画面差分がない作業の capture_required を文字列 "true" にすると、撮影指示を落として publishable が成功した。

```mermaid
flowchart TD
  A[launch.json の制約 3 項目] --> B{各値は未指定か真偽値か}
  B -->|1 件でも不正| C[not-prepared で停止し記録を保持]
  B -->|すべて有効| D[true の制約だけ有効化]
  D --> E[準備済み記録の他の条件を確認]
  E --> F[自動進行や公開の判定へ]
```

[Restrictions](Launch.lean) の valid_iff と enabled は任意長の列について、不正値がない場合に限り復号でき、有効な項目が true の位置と一致することを示す。[照合](verify-launch.ts) は実際の Git 作業ツリーで、未指定・false・true・文字列 "true" の 4 種を各キーに割り当てた全 64 通りを比較する。27 通りが有効で 37 通りが不正となる。[結合テスト](../skills/implement/tests/launch-publishable.test.ts) は数値と null も含め、publishable、published、run の停止とファイル内容の不変を検査する。正常な真偽値に書き換えられた場合や、キー自体が削除された場合の元の意図は復元できない。

## 複数の排他記録から報告する理由

[holders.ts](../skills/implement/scripts/holders.ts) は自分と同じ PID の記録を先に調べる。他の記録の判定結果が複数残れば busy、child-left-running、holder-unreadable の順で選び、同順位では最小 PID を報告する。[HolderOrder](Boundaries.lean) の minimum と order_independent は、確定した非空の候補列に対して選ばれる順位と PID が最小で、並べ替えても同じになることを示す。列挙中のプロセス終了や、数値変換して同じ値になる異なるファイル名の識別は保証しない。

[照合用コード](verify-launch.ts) は fast-check で読めない記録を 2〜12 件ずつ生成し、100 組について実際の hold が返すファイル名を調べる。大小比較を逆転した実装で失敗し、最小反例は PID 2 と 3 だった。ここでは不正な JSON を読み取るだけで、該当 PID にシグナルを送らない。

## テスト用作業ツリーを複製する条件

[複製処理](../skills/implement/tests/_launch-fixture.ts) はテンプレートを作った時点で、ルートのバイト列を含む通常ファイルを記憶する。各コピーは新規ディレクトリに作り、該当ファイルだけ元のバイト列から置換する。ルートのバイト長が異なる場合と、リンク先文字列にテンプレートのルートを含む場合は停止する。以前はファイルを Latin-1 で文字列化して Unicode のパスと比較していた。日本語の TMPDIR では置換が漏れ、あるコピーの launch.json に書いた空オブジェクトが別のコピーから見えた。

[Relocation](Boundaries.lean) の equal_width、position、boundary は、変更しないバイト列とルートが交互に現れるモデルで、同じバイト長の置換が全長と各境界の位置を保つことを示す。ヒットの探索、ファイルの意味、相対リンクの解決はモデル外。[複製テスト](../skills/implement/tests/fixture-copy.test.ts) は fast-check で作った 1,000 個のバイト列にルートを挟み、独立した 2 コピーを期待値とバイト単位で比較する。先頭の 1 箇所しか置換しない改変で失敗した。[一時領域テスト](../skills/implement/tests/temp-dir-cleanup.test.ts) では日本語の親ディレクトリで agree、body、複製の独立性を両方の起動位置から確認する。

Git のサンプルフックの複製を省き、ローカル作業では git remote -v 用の模擬シェルの起動を省いた。CLI・準備・公開関連では従来どおり模擬リモートを使い、Git の障害を注入するテストは専用のラッパーを優先する。[本文テスト](../skills/implement/tests/launch-body.test.ts) は修正後の受理済み状態を、[公開テスト](../skills/implement/tests/launch-publish.test.ts) は媒体付きの公開後に追記した状態を再利用する。実際の公開先はテスト用のローカルリポジトリと模擬 gh に限る。

### 全件の再計測（2026-12-14）

同じ端末、Bun 1.4.5、同じ 60 ファイル、4 並列、同じ test-timings.json で、各行は `/usr/bin/time -p bun run test` を 1 回実行した結果。CPU 秒は user と sys の合計。依存関係は共通で、変更前の再計測は作業開始時点の一時コピーで行った。

| 実行順 | 成功 / 全件 | 経過秒 | CPU 秒 |
| --- | ---: | ---: | ---: |
| 変更前の初回 | 926 / 927 | 305.86 | 461.41 |
| 複製と模擬 Git を変更 | 928 / 928 | 164.44 | 339.17 |
| 本文と公開の準備を共有、バイナリの検査を追加 | 929 / 929 | 198.93 | 353.26 |
| 変更前の再計測 | 927 / 927 | 189.50 | 392.05 |
| 制約の検査まで含む最終版 | 929 / 929 | 204.69 | 361.32 |

初回は [Issue の書き込み失敗と読み戻し失敗](../skills/scoping/tests/verify-issue.test.ts) をまとめたテストが 5 秒でタイムアウト。単独では 564 ms で成功した。両条件を独立したテストに分け、複製の検査を 1 件追加した。制限時間は変更していない。

最後の 2 回では経過時間が 8.0% 増え、CPU 時間が 7.8% 減った。1 分間の負荷平均は最終版の開始時に 11.62、終了直後に 88.46 で、経過時間の短縮は確認できない。ログから各テスト時間をファイル単位で合算すると launch-run が 98.86 → 61.41 秒、launch-body が 38.30 → 19.07 秒、launch-ready が 27.26 → 38.55 秒。並列実行のため、これらの合計は全体の経過時間と異なる。

- fixture() を 1 回作った後、同じ引数の 30 コピーを performance.now() で計測した。実行順は前・後・後・前・前・後。変更前は 528.56、503.32、489.09 ms、変更後は 376.88、250.26、264.39 ms。中央値は 47.5% 短縮した。
- 別の一時コピーで模擬 Git のシェル冒頭にログ 1 行の追記を入れ、[10 巡目に受理するケース](../skills/implement/tests/launch-run.test.ts) を単独実行した。準備を含むシェル起動は 457 回から 7 回になり、両方とも成功した。実際の Git コマンドは引き続き実行している。

## 新規 PR の作成、添付、記録

[公開処理](../skills/implement/scripts/publish.ts) は、作成応答から得た番号を同じ実行内の添付と記録で保持する。以前は応答の末尾の数字をそのまま編集先に使い、記録時にはブランチから別途 PR を探していた。模擬 gh が別リポジトリの #123 を返すと、対象リポジトリの #123 を編集して #9 を記録できた。9007199254740993 を返すと編集先が 9007199254740992 に丸められた。

```mermaid
flowchart TD
  A[gh pr create 成功] --> B{末尾の URL は対象リポジトリかつ番号は正の安全な整数か}
  B -->|不正| X[停止して人が照合]
  B -->|一致| C{添付あり}
  C -->|あり| D{PR 再取得・作成先と一致・本文は送信時のまま}
  D -->|不明または不一致| X
  D -->|一致| E[確認済みの番号に添付]
  E -->|失敗| X
  E -->|成功| F{PR 再取得・作成先と一致・本文と媒体の参照を確認}
  C -->|なし| F
  F -->|不明または不一致| X
  F -->|一致| G[公開記録を追加]
```

- URL は空白を除いた最終行が `https://github.com/{owner}/{repo}/pull/{number}` と一致するときだけ採用する。番号は 1 以上 9007199254740991 以下で、先頭ゼロや指数表記も拒否する。読み込んだ公開履歴・API の PR 番号・撮影番号には同じ安全な整数の述語を使う。
- 新規作成の読み戻しでは対象ブランチの候補が 1 件であり、番号、URL、open 状態、draft、作成者、HEAD、base が一致する必要がある。[回帰テスト](../skills/implement/tests/launch-publish.test.ts) は別リポジトリ、番号の丸め、候補の消失、閉鎖、本文・URL の変更、添付後の番号変更を再現し、編集回数と記録の有無を確認する。非公開のローカル Git と模擬 gh のみを使う。
- [Pull](Launch.lean) の attach_iff、record_iff、swapped は、URL をリポジトリと番号に分解できたという前提で、確認すべき時点と対象の一致を示す。実際の HTTP、権限、文字列の構文解析はこのモデルに含まれない。読み戻しと次の書き込みは原子的ではなく、間に第三者が編集する可能性がある。停止前の push、PR 作成、完了済みの添付は取り消さない。手動復旧時には作成した PR と現在の状態を再照合する。

## 既存 PR の各照合

模擬 gh の一覧で Draft 解除直前の URL を別リポジトリに変更するか、状態を closed に変えると、従来はどちらも解除コマンドを 1 回呼び、成功を返した。合意時も、マージ先リポジトリの差し替えを見逃していた。検索条件で open と対象リポジトリを指定するだけでは、実際の応答が条件を満たす保証にならない。

```mermaid
flowchart TD
  A[公開・再記録・合意・Draft 解除で PR を照合] --> B{保存済みの番号と URL は整合するか}
  B -->|不一致| X[記録を変更せず停止]
  B -->|一致または初回| C{対象リポジトリとブランチの候補が 1 件か}
  C -->|いいえ| X
  C -->|はい| D{マージ先リポジトリ・番号・URL が一致し open か}
  D -->|いいえ| X
  D -->|はい| E[操作別に commit・本文・Draft などを検査]
  E -->|不一致| X
  E -->|次の照合が必要| C
  E -->|すべて通過| F[その操作を確定]
```

- [公開処理](../skills/implement/scripts/publish.ts) は保存済み URL を対象リポジトリと正の安全な整数の番号から再構築して比較する。手動で初めて記録する場合は照合元の番号がないため、唯一の候補の番号で URL を検証する。公開禁止時の合意は従来どおり PR 照合を行わない。
- [Draft 解除](../skills/implement/tests/launch-ready.test.ts) は初回、解除直前、解除後に同じ条件を検査する。既に解除済みなら初回で終了する。解除後の不一致は成功扱いしないが、既に起きた外部の変更は戻せない。
- [Lean](Launch.lean) の `Pull.confirmed_iff`、`mismatch_persists`、`no_read` は、対象が正当で照合が 1 回以上あり、任意長の列ですべての照合が一致することをモデルの成功条件とする。途中に不一致があればその後に一致しても失敗する。[実装との比較](verify-launch.ts) は番号・URL・open・マージ先の一致を 16 通り列挙する。API の呼び出し回数やタイミング、URL 文字列の解釈は Lean の証明範囲外。

## Draft 解除に必要な CI 結果

[CI](Launch.lean) の pass_iff は任意長の検査結果について、空でなく全件 pass かつ取得の終了値が 0 の場合に限り CI の判定が成功することを示す。failure_first は全件が既知の分類なら、fail・cancel・skipping のいずれかが pending より優先されることを示す。対象は gh の bucket であり、個々の検査内容の妥当性、必須の検査が全部報告されたか、解除までに変化しなかったかは対象外。

| 判定順 | 条件 | 結果 |
| --- | --- | --- |
| 1 | 読めない JSON、未知の分類、不正な行 | pulls-unreadable |
| 2 | 空配列または結果なしの専用メッセージ | no-checks |
| 3 | 失敗・取消・スキップあり | checks-failed |
| 4 | 未完了あり | checks-pending |
| 5 | 全件成功でも取得コマンドが異常終了 | pulls-unreadable |
| 6 | それ以外 | 本文・媒体・HEAD の確認へ |

[照合用コード](verify-launch.ts) は 6 分類の 3 件の順序付き列と終了値 2 通り、計 432 通りを [checksOf](../skills/implement/scripts/publish.ts) と照合する。[通常テスト](../skills/implement/tests/launch-ready.test.ts) は fast-check で 1,000 ケースを検査する。終了値を無視する改変では pass 1 件、終了値 1 で失敗した。停止の 4 分類と成功は、実際のプロセスを起動して draft 解除の有無も検査する。全組み合わせでプロセスを起動する構成にはしていない。

### 公開処理とテスト整理後の再計測（2026-12-14）

[検査](../skills/implement/tests/launch-check.test.ts)、[撮影後の再開](../skills/implement/tests/launch-capture-run.test.ts)、[Draft 解除](../skills/implement/tests/launch-ready.test.ts)、[Codex](../skills/implement/tests/launch-codex.test.ts) と [agy](../skills/implement/tests/launch-agy.test.ts) の準備状態を複製して使う。模擬コマンドは呼び出し元の Bun を直接使い、実行パスに空白がある場合や長い場合は env を経由する。公開結果は項目順・値・排他記録の掃除を成功テストで一緒に検査する。CI の個別起動を 13 件から 4 件に整理し、生成テストと作成先の検査を各 1 件追加、掃除の 3 件を統合したため、929 − 9 ＋ 2 − 3 ＝ 919 件になった。

同一端末で `/usr/bin/time -p bun run test` を順次実行した。いずれも Bun 1.4.5、4 並列、同じ test-timings.json と依存関係。変更前と途中版は作業開始時に作った一時コピーを使い、最終版は作業中のリポジトリで測定した。

| 実行順 | 成功 / 全件 | 経過秒 | user ＋ sys 秒 |
| --- | ---: | ---: | ---: |
| 変更前 1 | 928 / 929 | 399.38 | 439.88 |
| 途中版 | 922 / 922 | 284.06 | 391.65 |
| 変更前 2 | 929 / 929 | 233.75 | 382.24 |
| 最終版 | 919 / 919 | 229.40 | 356.00 |

初回は [proof.test.ts](../skills/implement/tests/proof.test.ts) が失敗するはずのテストを実行不能と判定した。所要 124.81 秒で、原因はログから確定できない。単独再実行は 275 ms で成功し、変更前 2 と最終版でも成功した。制限時間は緩和していない。

最後の 2 回のログの対象ファイルは同じ 60 件。全体の経過時間は 1.9%、CPU 時間は 6.9% 減少した。ファイル内のテスト時間の合計では launch-run が 90.01 → 62.20 秒、launch-check が 40.42 → 25.34 秒、launch-media が 51.91 → 72.89 秒、launch-capture が 33.59 → 47.60 秒。並列で重なるため単純に合算できない。外部負荷は固定できず、開始時の 1 分間の負荷平均はそれぞれ 56.64 と 43.11 だった。最終版の単一計測から継続的な高速化や特定の変更の寄与までは断定できない。

## 既存 PR の検証追加と撮影準備の再利用

[撮影の準備](../skills/implement/tests/_launch-fixture.ts) を実装セッションごとに行い、複製後に個別の撮影コマンドを設置する。[複製テスト](../skills/implement/tests/fixture-copy.test.ts) で実装時刻の一致、コマンドの独立、Git が報告したディレクトリと記録先の一致を確認する。テスト用の linked worktree では絶対パスの gitdir を直接読み、他の形式は Git に問い合わせる。撮影失敗後の再停止と手動復旧は 1 件にまとめた。Draft 解除の反例を 2 件追加し、合計は 919 − 1 ＋ 2 ＝ 920 件。

| Bun 1.4.5、4 並列、60 ファイル | 成功 / 全件 | 経過秒 | user ＋ sys 秒 |
| --- | ---: | ---: | ---: |
| 変更前 | 919 / 919 | 163.79 | 403.70 |
| 変更後 | 920 / 920 | 157.33 | 371.15 |

同じ依存関係と時間設定で、変更前は一時コピー、変更後は作業リポジトリで計測した。中断した実行は除外した。開始時の 1 分負荷平均は 7.14 と 6.92。経過時間は 3.9%、CPU 時間は 8.1% 短縮した。各ファイルのテスト時間の合計は launch-capture が 25.73 → 16.34 秒、launch-run が 68.15 → 59.16 秒、launch-publish が 61.17 → 52.60 秒、launch-review が 25.52 → 29.31 秒。各 1 回の比較であり、外部負荷や実行順の影響を含む。

一時コピーで open 判定だけを取り除くと、Lean との比較が closed の反例を検出し、合意・公開前検査・再記録・Draft 解除の回帰テスト計 5 件が失敗した。
