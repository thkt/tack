---
name: scoping
description: Turn a specific request or selected finding into one verifiable GitHub Issue. Agree on scope, publish when requested and hand off to /implement.
---

# /scoping

Start directly for one clear change. Reuse [discovery](../discovery/SKILL.md) decisions and [sweep](../sweep/SKILL.md) evidence. Preserve dependencies, shared constraints and the overall check. Return only unresolved product choices to /discovery.

## Verify the change

Read target rules, README and prior decisions. Run [verify-issue.ts](scripts/verify-issue.ts) there by absolute path with Bun (`--help`). Parallelize independent reads. Ask only about consequential gaps. Respect partial or withdrawn decisions. For advice, stop with findings. Selection grants no permission to post or create pending records.

- Preserve contributions and reconcile comments (`--view`). Compare findings and proposed Issues with `--search` by trigger, impact and scope. Cite URLs and reasons. Separate distinct scopes. Failed comparison blocks creation.
- Reproduce bugs and selected findings on reported and available comparison versions. Trace inputs to causal `file:line`, shared causes and impact. If unknown, scope an investigation reporting findings in the PR.
- For removals, renames or unclear intent or compatibility, batch `--trace` pairs. Verify history, PRs, Issues and callers.
- Inspect UI. Agree on layout, widths, interactions, keyboard, focus, states and navigation. For shared or persistent state include transitions, invariants and assumptions.
- Prefer existing components, standard APIs or installed libraries. Before proposing dependencies run `--package`. Trial outside repo with scripts disabled and clean up. Skip and report if offline or scripts cannot be disabled. Wait for human approval, dependency and lockfile on default branch. Record commit and checks.

Verify CLI locally and external claims against matching versions with `use-cli-scout`. Record inputs, environment, versions, results and limits. Exclude unverified claims. Avoid production writes. Mocks cannot establish service behavior.

## Verification and handoff

Write the agreement once. Keep hypotheses and open decisions separate.

- Goal and beneficiary — cite a dated incident, report, announcement or user decision with source, or quote agreed parent Issue. Ask for missing evidence. Technical findings, README goals and “proceed” alone are insufficient.
- `## 範囲` — quotable requirements, inputs, outputs, silent and visible failures, preserved behavior and exclusions.
- `## 完了条件` — one agreed user outcome (quote verbatim when available) and one in-scope counterexample where checks pass but users still experience failure. Preserve action direction and explain detection.

Map checks before review and draft PR CI (`--check`). Include setup, observations, approvals and handoffs. CI remains unverified until run. For capture verify startup, auth and data. Agree on screen, width, actions and expected display under `必要媒体`.

For each blocked or manual step reassess alternatives and agree verbatim. Never defer to `launch.ts` or its sessions.

| Option               | Agreement                                                             |
| -------------------- | --------------------------------------------------------------------- |
| check か撮影に入れる | Include tests or capture conditions.                                  |
| 担当を決めて引き継ぐ | Remove from criteria. Name owner and timing. Report unverified in PR. |
| 今回の範囲から外す   | Remove from criteria and verification. Record why.                    |

Check contradictions and bias. For ambiguity, difficult verification, cross-cutting changes, compatibility, removals, dependencies, security, UI or shared/persistent state, request one independent AI review. Supply evidence and requirements without conclusions. Include counterexamples before UI or state design approval. Address findings, disclose gaps and stop on material unresolved decisions.

## Publish or hand off

- Scope only — return the agreement. Draft only — check `--draft` locally, return Markdown and stop.
- Publish only with approval. A creation or update request authorizes that action. Recheck assumptions, lint additions and test removals or replacements in a disposable worktree. Record commit, date, results and gaps.
- Use `--save TITLE BODY_FILE` directly. Check `citable_lines`, missing sections, snapshot, target and permission. Only for requested prior confirmation, show the exact saved title (including prefix) and body and wait. Execute returned arguments unchanged. Reconcile changes first. Never resend blindly. Report URL, state and scope.
- Comment only on request via fresh `--view --save` and `--investigate`. Keep hypotheses in separate local Markdown. Retry with the same file. Never edit other comments. Reassess after body changes.
- Use immediate `handoff` or fetch `--handoff` if absent, delayed or changed. Stop on failure or open decisions. Check title, body and citations suffice for implementation, verification and PR. Comments alone cannot change expectations. Pass URL and `handoff_id`. Never start implementation.
