---
name: scoping
description: Agree on scope, acceptance criteria and verification. Draft or publish a GitHub Issue from a request, existing Issue or selected findings. Leave implementation to /implement.
---

# /scoping

Read the named or current repo's rules, README and prior decisions. Run [verify-issue.ts](scripts/verify-issue.ts) there by absolute path with Bun. Read `--help` first.

## Agree on the outcome

- Clarify who benefits, the goal, what must stay unchanged and the measurement. Treat proposed solutions and gains as hypotheses. Recommend alternatives with trade-offs. Ask early about intent, authority and tolerances. Pause only dependent work. Keep partial or withdrawn decisions open. Cite blocking rules verbatim with paths.
- Cite a dated observed incident, report or announcement with link or ID, a dated user decision with session ID if available, or an agreed parent issue with number and wording. Technical findings, README goals and “proceed” alone do not establish user need. Disclose missing evidence and ask.
- Use `--view` for existing Issues. Preserve contributions, incorporate comment decisions and recheck prior agreements. From `/sweep` or `/implement`, reproduce only selected findings on reported and available comparison versions. Record impact and gaps. Selection grants no permission to post. Create no pending records.
- For findings or new Issues, use `--search`. Compare triggers, impact and scope. Report matching URLs and reasons. Keep distinct scopes separate. On search or comparison failure, do not create a new Issue. When publication is requested, use `--view` (update) or `--search` (create) with `--save`. Review the snapshot and target.

## Bound the change

- Agree on minimal scope, exclusions, inputs, outputs and failures including invalid inputs that risk silent errors. Compare existing components, standard APIs and installed libraries with custom work.
- Use `--trace` for changes, removals and renames. Read the introducing commit, linked PR and Issue. Check references across code, rules, docs and tests. Follow behavior with `git log -S` or `git blame`. Cross-check completeness independently, test empty searches against a known match and resolve errors or gaps.
- Bugs: trace the failing input to the causal `file:line` before agreeing on a fix. Check co-added files and the same template or generator for the failure mechanism. Record affected and unaffected cases. If the cause is unknown, scope an investigation with findings in the PR body for the PR reviewer.
- UI: inspect screens, design system and tests. Agree on interaction, keyboard, focus, states, widths, layout and navigation. For persistent or shared state, document transitions, invariants, assumptions and gaps. Get independent review before design approval. Have an uninvolved agent seek counterexamples without seeing your conclusions. Report findings or none.
- Dependencies: the user decides. Verify names in official docs or source README. Check `--package` before proposing a dependency. Trial outside the repo with install scripts disabled and clean up. Skip and report if offline or unable to disable scripts. Wait for the user's dependency and required lockfile on the default branch. Record the commit and checks.
- Verify CLI behavior locally and external claims via version-matched sources with `use-cli-scout`. Exclude any `unverified external claim` from assumptions and criteria. If needed, run a minimal representative experiment within permissions, avoid production writes and record version, inputs, environment, results and limits. Mocks cannot prove service behavior.

## Verification and handoff

- Run `--check` for the default branch. Inspect tests, triggers and job conditions for draft PR coverage. Report gaps. Agree on checks before review and CI after publication. CI-only results remain unverified without publication.
- For capture, agree on screen, width, actions and expected display under `必要媒体`. Verify startup, auth and data. For each blocked or manual step, agree on one option below, record it verbatim and reassess alternatives. Never assign deferred work to `launch.ts` or its implementation or review sessions.

| Option | Agreement |
| --- | --- |
| check か撮影に入れる | Include tests or capture conditions in scope. |
| 担当を決めて引き継ぐ | Remove from criteria. Name owner and timing. Report unverified in PR. |
| 今回の範囲から外す | Remove from criteria and verification. Record why. |

## Draft and publish

Use `[Bug]` for defects, `[Feature]` for behavior changes, `[Docs]` for docs or `[Chore]` for maintenance. Use the required headings from `--help` unchanged even in English. Give goal and source, then one quotable requirement per bullet. Pair actions with observable results and checks.

1. Add relevant setup, assumptions, approvals, handoffs, media, `## 不変条件` or `## 状態と遷移`. Reassess changes. Seek independent review for contradictions or bias, reuse applicable reviews and disclose missing review. Run `--draft`. Return the local draft, scope and open decisions unless explicitly authorized.
2. Before publication, verify assumptions across scope. Lint exact additions and test claimed deletion or replacement results in a disposable worktree. Record commit, date, results and gaps. Confirm repo, actor, role, branch, operation and Issue access. Stop on insufficient permission. Use returned `--create` or `--edit` arguments only after approval. Reconcile any changes before continuing. Inspect uncertain writes on GitHub. Never resend blindly or update without approval. Report URL, state, and agreed scope.
3. Before handoff run `--handoff`. Stop on failure or unresolved decisions in body or comments. Check `citable_lines` against agreements and title/body sufficiency for implementation, verification and PR. Never start implementation.
