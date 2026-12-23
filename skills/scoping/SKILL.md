---
name: scoping
description: Scope one verifiable change, investigate a finding or create or update a GitHub Issue on request. Use /discovery for open product questions and /implement for implementation.
---

# /scoping

Selection grants no permission to post or create pending records. Never start implementation.

## Agree on one change

Read target rules, README and decisions. Reuse [discovery](../discovery/SKILL.md) and [sweep](../sweep/SKILL.md) evidence. Preserve shared constraints, dependencies and overall verification. Respect changed decisions. Ask only about consequential gaps.

Run [verify-issue.ts](scripts/verify-issue.ts) there by absolute path with Bun (`--help`). Parallelize relevant checks.

- Edits — preserve contributions and reconcile comments (`--view`). Findings or new Issues — compare `--search` matches by trigger, impact and scope. Cite URLs and reasons. Separate distinct scopes. Failed comparison blocks creation.
- Reproduce bugs and selected findings on reported and available comparison versions. Trace inputs to causal `file:line`, shared causes and impact. Unknown cause warrants investigation with findings in the PR.
- For removals, renames or unclear intent or compatibility, batch `--trace` pairs. Verify history, PRs, Issues and callers.
- Inspect UI. Agree on layout, widths, interactions, keyboard, focus, states and navigation. For shared or persistent state include transitions, invariants and assumptions.
- Prefer existing components, standard APIs or installed libraries. Before proposing dependencies run `--package`. Trial outside repo with scripts disabled and clean up. Skip and report if offline or scripts cannot be disabled. Wait for human approval, dependency and lockfile on default branch. Record commit and checks.

Verify CLI locally and external claims against matching versions with `use-cli-scout`. Record inputs, environment, versions, results and limits. Exclude unverified claims. Avoid production writes. Mocks cannot establish service behavior. For investigation alone, report findings and stop.

## Verification and handoff

Write the agreement once as Issue Markdown. Separate hypotheses and open decisions.

- Goal and beneficiary — cite a dated incident, report, announcement or user decision with source, or quote an agreed parent Issue. Technical findings, README goals and “proceed” alone are insufficient.
- `## 範囲` — quotable requirements, inputs, outputs, silent and visible failures, preserved behavior and exclusions.
- `## 完了条件` — agreed user outcome (quote verbatim when available) and an in-scope counterexample where checks pass but users still experience failure. Preserve action direction and explain detection.

Map checks before review and draft PR CI (`--check`). Include setup, observations, approvals and handoffs. CI remains unverified until run. For capture verify startup, auth and data. Agree on screen, width, actions and expected display under `必要媒体`.

For each blocked or manual step reassess alternatives and agree verbatim. Never defer to `launch.ts` or its sessions.

| Option               | Agreement                                                             |
| -------------------- | --------------------------------------------------------------------- |
| check か撮影に入れる | Include tests or capture conditions.                                  |
| 担当を決めて引き継ぐ | Remove from criteria. Name owner and timing. Report unverified in PR. |
| 今回の範囲から外す   | Remove from criteria and verification. Record why.                    |

Check contradictions and bias. For ambiguity, difficult verification, cross-cutting changes, compatibility, removals, dependencies, security, UI or shared/persistent state, combine all risks in one independent AI review. Supply evidence and requirements without conclusions. Include counterexamples before UI or state design approval. Address findings and disclose gaps. Stop on material unresolved decisions.

Scope only — return the agreement. Draft only — run `--draft` locally and return Markdown. Stop there.

## Publish

Publish only with approval. A create or update request authorizes that action.

1. Recheck assumptions, lint additions and test removals or replacements in a disposable worktree. Record commit, date, results and gaps.
2. Append `--save TITLE BODY_FILE` to `--search` or `--view`. Read separately first only if needed to write the content. Check matches, `citable_lines`, missing sections, snapshot, target and permission.
3. Show the exact saved title and body and wait only for requested previews. Run returned arguments unchanged. Reconcile changes first. Never resend blindly. Report URL, state and scope, then stop.

## Only on request

- Comment via fresh `--view --save` and `--investigate`. Keep hypotheses in separate local Markdown. Retry with the same file. Never edit other comments. Reassess after body changes.
- For implementation handoff use immediate `handoff` or fetch `--handoff` if absent, delayed or changed. Stop on failure or open decisions. Check title, body and citations suffice for implementation, verification and PR. Comments alone cannot change expectations. Pass URL and `handoff_id`.
