---
name: scoping
description: Agree on scope, acceptance criteria and verification. Draft or publish a GitHub Issue from a request, existing Issue or selected findings. Leave implementation to /implement.
---

# /scoping

Read the target repo’s rules, README and prior decisions. From there run [verify-issue.ts](scripts/verify-issue.ts) by absolute path with Bun. Start with `--help` for Issue format and publication steps.

## Agree on the outcome

- Identify who benefits, the observable result and what must stay unchanged. Treat proposed solutions and gains as hypotheses. Ask only about unresolved decisions that affect the outcome, scope or verification. Continue independent work. Revisit withdrawn or partial decisions.
- Cite a dated incident, report, announcement or user decision with its source, or quote the agreed parent Issue. Ask for missing evidence. Technical findings, README goals and “proceed” alone do not establish user need.
- Reproduce selected findings on reported and available comparison versions. Record impact and gaps. Selection grants no permission to post or create pending records.
- Preserve contributions and reconcile comments with agreements (`--view`). For findings or new Issues compare `--search` results by trigger, impact and scope. Report matches with URLs and reasons. Keep distinct scopes separate. If comparison fails, do not create an Issue.

## Bound the change

- Agree on inputs, outputs, failures (including silent errors), scope and exclusions. Prefer existing components, standard APIs or installed libraries when they suffice.
- Investigate only gaps that could change the decision, scope or checks. For every removal or rename, and whenever intent or compatibility is unclear, use `--trace` and verify the relevant history, PRs, Issues and callers.
- For bugs, trace a failing input to a causal `file:line`. Check related cases when the cause is shared. If the cause is unknown, scope an investigation and report findings in the PR body.
- For UI, inspect screens and agree on layout, widths, interactions, keyboard, focus, states and navigation. For shared or persistent state, agree on transitions, invariants and assumptions. Before approving these designs, get an independent search for counterexamples without disclosing your conclusions.
- Before proposing a dependency use `--package`. Trial outside the repo with install scripts disabled and clean up. Skip and report if offline or scripts cannot be disabled. Wait for human approval and the dependency and required lockfile on the default branch. Record the commit and checks.
- Verify CLI behavior locally and external claims against matching versions with `use-cli-scout`. Exclude unverified claims from assumptions and criteria. Avoid production writes. Record inputs, versions, environment, results and limits. Mocks cannot prove service behavior.

## Verification and handoff

Before handoff, agree on one user-visible outcome and one concrete case within scope where the user would still experience failure even if the planned checks pass. Write both under `## 完了条件`. Quote the agreed outcome verbatim when available. Preserve the direction of the requested action in the counterexample and explain how to detect it. Keep unrelated behavior changes as separate proposals outside the acceptance criteria.

Use `--check` to assess draft PR coverage and gaps. Agree on checks before review and CI after publication. CI-only results remain unverified until run. For capture, verify startup, auth and data. Agree on screen, width, actions and expected display under `必要媒体`.

For each blocked or manual step, agree on one option verbatim and reassess alternatives. Never assign deferred work to `launch.ts` or its implementation or review sessions.

| Option               | Agreement                                                             |
| -------------------- | --------------------------------------------------------------------- |
| check か撮影に入れる | Include tests or capture conditions in scope.                         |
| 担当を決めて引き継ぐ | Remove from criteria. Name owner and timing. Report unverified in PR. |
| 今回の範囲から外す   | Remove from criteria and verification. Record why.                    |

## Draft and publish

- Give each requirement a quotable bullet with observable results and checks. Include the goal and source, scope, preserved behavior, exclusions, verification plan, shared observations and relevant setup, approvals and handoffs. Get an independent review for contradictions or bias, reuse applicable reviews and disclose gaps. Run `--draft`. Return the local draft, scope and open decisions.
- Publish only with approval. Recheck assumptions, lint additions and test removals or replacements in a disposable worktree. Record commit, date, results and gaps. Follow the CLI’s `--save` procedure. Verify the snapshot, target and permission. Reconcile changes first. Never resend blindly. Report URL, state and agreed scope.
- Keep optional investigation details and hypotheses in a separate local Markdown file. Comment only with approval, using a fresh `--view --save` and `--investigate`. Reuse the file on retry. Never edit another comment. Reassess relevance after body changes.
- Run `--handoff`. Stop on failure or unresolved decisions. Treat investigations as hypotheses. Reconcile conflicting or missing agreements in the body with the user. Never change expectations from comments alone. Check `citable_lines` against agreements and ensure title and body suffice for implementation, verification and PR. Never start implementation.
