---
name: scoping
description: Scope one verifiable change, investigate a finding or create or update a GitHub Issue on request. Use /discovery for open product questions and /implement for implementation.
---

# /scoping

Selection grants no permission to post or create pending records. Never start implementation.

## Agree on one change

Read target rules, README and decisions. Reuse [discovery](../discovery/SKILL.md) and [sweep](../sweep/SKILL.md) evidence for unchanged commits, inputs and environments. Preserve dependencies, shared constraints and overall verification. Resolve consequential gaps.

Run [verify-issue.ts](scripts/verify-issue.ts) by absolute path with Bun in the target (`--help`). Parallelize independent checks. For authorized creation or update, append `--save` on the first search or single Issue read. Include TITLE BODY_FILE immediately if ready.

For clear changes establish current behavior, impact and verification. Add only applicable investigations:

- Reconcile edits with contributions and comments (`--view`). For findings and creation compare trigger, impact and scope across open and closed `--search` matches. Batch plausible or unclear matches with `--view` (comma-separated numbers). Excerpts cannot rule out duplicates. Cite URLs and distinctions. Block creation on incomplete comparison.
- Reproduce bugs and selected findings on reported and available comparison versions. Trace inputs to causal `file:line`, shared causes and impact. For unknown causes scope investigation with PR findings.
- Batch `--trace` for removals, renames and unclear intent or compatibility. Check history, PRs, Issues and callers.
- For UI inspect and agree on layout, widths, interactions, keyboard, focus, states and navigation. Specify shared or persistent state transitions, invariants and assumptions.
- Prefer existing solutions. For new dependencies run `--package`, trial outside repo with scripts disabled, then clean up. Skip and report unsafe or offline trials. Await human approval and dependency with lockfile on default branch. Record commit and checks.

Verify CLI locally and external claims with `use-cli-scout` against matching versions. Record inputs, environment, versions, results and limits. Exclude unverified claims. Avoid production writes. Mocks cannot establish service behavior. For investigation alone report and stop.

## Verification agreement

The Issue URL connects the skills. For implementation require an open Issue with a typed title, clear scope and completion criteria in the body. Separate hypotheses and unresolved decisions. Comments alone cannot change requirements.

- Goal and beneficiary — cite a dated incident, report, announcement or user decision with source, or quote an agreed parent Issue. Technical findings, README goals and “proceed” alone are insufficient.
- `## 範囲` — quotable requirements, inputs, outputs, silent and visible failures, preserved behavior and exclusions.
- `## 完了条件` — agreed user outcome (quote verbatim when available) and an in-scope counterexample where checks pass but users still experience failure. Preserve action direction and explain detection.

Agree on required evidence, owners and timing. Check feasibility including draft PR CI (`--check`). CI remains unverified until run. For UI or required capture, check startup, auth and data. Specify screen, width, actions and expected display under `必要媒体`. Leave tool selection and execution to /implement.

Under `## 検証` include only applicable exact lines, one per requirement. Use `- ローカル検査必須` for mandatory local checks and `- 撮影必須` for UI or required capture. CI alone does not require local checks.

Reassess blocked or manual steps and agree verbatim.

| Option               | Agreement                                                             |
| -------------------- | --------------------------------------------------------------------- |
| check か撮影に入れる | Include tests or capture conditions.                                  |
| 担当を決めて引き継ぐ | Remove from criteria. Name owner and timing. Report unverified in PR. |
| 今回の範囲から外す   | Remove from criteria and verification. Record why.                    |

Check contradictions and bias. For ambiguity, difficult verification, cross-cutting changes, compatibility, removals, dependencies, security, UI or shared/persistent state, request one independent AI review covering all risks. Send only relevant requirements, evidence, source pointers and unresolved risks. Omit conclusions and transcripts. Request targeted verification of gaps. Include counterexamples before UI or state design approval. Address findings, disclose gaps and stop on material unresolved decisions.

Scope only — return agreement. Draft only — return local `--draft` Markdown. Stop there.

## Publish

Publish only with approval. Create or update requests authorize that action.

1. Verify assumptions at the relevant commit directly. Use a disposable worktree for mutations, installs and test or lint trials. Verify lint additions and test removals or replacements. Record commit, date, results and gaps.
2. If the first read returned `prepare`, append TITLE BODY_FILE and run locally. Check matches, `citable_lines`, missing sections, target and access.
3. Only for requested previews, show exact title and source file contents and wait. Run returned `--publish` arguments unchanged. On drift reconcile and save again. Never resend blindly. Report URL, state and scope. Stop.

## Comments

Only on request, comment via fresh `--view --save` and `--investigate`. Keep hypotheses in separate local Markdown. Retry with the same file. Never edit other comments. Reassess body changes.
