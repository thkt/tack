---
name: scoping
description: Investigate findings, scope one verifiable change or create/update a GitHub Issue on request. Use /discovery for product exploration and /implement for implementation.
---

# /scoping

Selection grants no permission to post or create pending records. Never start implementation.

Read target rules, README and decisions. Reuse [discovery](../discovery/SKILL.md) and [sweep](../sweep/SKILL.md) evidence for identical commits, inputs and environments. Preserve dependencies, shared constraints and overall verification.

Run [verify-issue.ts](scripts/verify-issue.ts) by absolute path with Bun in the target. Read `--help` for arguments and Issue format. For authorized writes use `--save` on first read. Remove returned `dir` after completion. Parallelize independent checks.

## Investigate

- Findings or creation — compare trigger, impact and scope across open/closed `--search` matches. Batch plausible/unclear candidates with `--view`. Cite URLs and distinctions. Incomplete comparison blocks creation.
- Edits — preserve contributions and reconcile comments. Comments alone cannot change requirements.
- Bugs and selected findings — reproduce across reported and available comparison versions. Trace inputs to causal `file:line`, shared causes and impact. If unclear, scope investigation with PR findings.
- Removals, renames or unclear intent/compatibility — batch `--trace` for history, PRs, Issues and callers.
- Dependencies — prefer existing solutions. For additions use `--package`. Trial outside repo with scripts disabled, then clean up. Report unsafe/offline omissions. Await human approval and dependency with lockfile on default branch.

Verify CLI locally and external claims with version-matched `use-cli-scout`. Avoid production writes. Mocks cannot prove service behavior. Record commit, date, inputs, environment, versions, results and limits. Exclude unverified claims. For investigation alone report and stop.

## Verification agreement

Accept equivalent existing prose. Separate hypotheses and open decisions.

- Goal and beneficiary — source a dated incident, report, announcement or user decision, or quote an agreed parent Issue. Technical findings, README goals and “proceed” alone are insufficient.
- Scope — quotable requirements, inputs, outputs, visible/silent failures, preserved behavior and exclusions.
- `## 完了条件` — quote agreed outcomes when available. Preserve action direction. Explain detection of an in-scope counterexample where checks pass but users still experience failure.

State what must hold across valid combinations before giving examples. Preserve mandatory checks and distinguish illustrative cases from limits on scope. Agree on evidence, owners and timing. Check feasibility including PR CI (`--check`). CI remains unverified until run.

- UI — inspect and agree layout, widths, interactions, keyboard, focus, states and navigation. Capture remains required while UI changes stay in scope.
- Capture — verify startup, auth and data. Specify screen, width, actions and expected display under `必要媒体`.
- Shared/persistent state — specify transitions, invariants and assumptions.

For blocked or manual steps reassess alternatives. Resolve mandatory blockers before publication. For negotiable steps agree verbatim.

| Option               | Agreement                                                             |
| -------------------- | --------------------------------------------------------------------- |
| check か撮影に入れる | Include tests or capture conditions.                                  |
| 担当を決めて引き継ぐ | Remove from criteria. Name owner and timing. Report unverified in PR. |
| 今回の範囲から外す   | Remove from criteria and verification. Record why.                    |

## Review and stop

Check contradictions and bias. For ambiguity, difficult verification, cross-cutting changes, compatibility, removals, dependencies, security, UI or shared/persistent state, request one independent AI review covering all risks. Send relevant requirements, evidence, sources and gaps without conclusions. Include counterexamples before UI/state approval. Address findings, disclose gaps and stop for material unresolved decisions.

For scope or draft alone return the agreement or local `--draft` and stop.

Publish only with approval. Create/update requests authorize that action. Verify assumptions, lint additions and test removals/replacements. Use disposable worktrees for mutations, installs and test/lint trials. Check matches, target, access, `citable_lines`, missing sections and verification flags. Only for requested previews show exact title and body and wait. Append title and body file to `prepare` if needed. Run returned `--publish` args after review. Reconcile changes and save again. If publication is uncertain, use `readback` with the URL or search again before retrying. Report URL, state and scope. Stop.

Comment only on request. Append details file to returned `--investigate` args. Keep hypotheses separate. Retry with identical details, preserve others’ comments and reassess body changes.
