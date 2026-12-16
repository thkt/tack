---
name: scoping
description: Agree on scope, acceptance criteria and verification. Draft or publish a GitHub Issue from a request, existing Issue or selected findings. Leave implementation to /implement.
---

# /scoping

Read the target repo’s rules, README and prior decisions. From there run [verify-issue.ts](scripts/verify-issue.ts) by absolute path with Bun. Start with `--help` for Issue format and publication steps.

## Agree on the outcome

- Establish who benefits, what must stay unchanged and the measurement. Treat solutions and gains as hypotheses. Ask about intent, authority and tolerances. Pause only dependent work. Reopen withdrawn or partial decisions. Cite blocking rules verbatim with paths.
- Cite a dated observed incident, report or announcement with link or ID, a dated user decision with session ID if available, or an agreed parent issue with number and wording. Technical findings, README goals and “proceed” alone do not establish user need. Ask for missing evidence.
- Reproduce only selected findings on reported and available comparison versions. Record impact and gaps. Selection grants no permission to post or create pending records.
- Preserve contributions and reconcile comment decisions with prior agreements (`--view`). For findings or new Issues compare `--search` results by trigger, impact and scope. Report matches with URLs and reasons. Separate distinct scopes. If comparison fails, do not create a new Issue.

## Bound the change

- Agree on inputs, outputs, failures (including silent errors), minimum scope and exclusions. Compare existing components, standard APIs and installed libraries with custom work.
- For changes, removals or renames, follow `--trace` through the introducing commit, linked PR and Issue. Cross-check references in code, tests, rules and docs against behavior history (`git log -S` or `git blame`). Resolve gaps.
- Bugs require a failing input traced to a causal `file:line` before agreeing on a fix. Check co-added files and the same template or generator for the failure mechanism. Record affected and unaffected cases. Otherwise scope an investigation with findings in the PR body for the PR reviewer.
- For UI, inspect screens, components and tests. Agree on layout, widths, interaction, keyboard, focus, states and navigation. For shared or persistent state, agree on transitions, invariants and assumptions. Get independent review before design approval. Have an uninvolved agent seek counterexamples without seeing your conclusions. Report the result.
- Check `--package` before proposing a dependency. Trial outside the repo with install scripts disabled and clean up. Skip and report if offline or scripts cannot be disabled. Wait for the approved dependency and required lockfile on the default branch. Record the commit and checks.
- Check CLI behavior locally and external claims against matching versions with `use-cli-scout`. Exclude any unverified external claim from assumptions and criteria. For experiments avoid production writes, record version, inputs, environment, results and limits. Mocks cannot prove service behavior.

## Verification and handoff

Before handoff, agree on one user-visible outcome and one concrete case within scope where the user would still experience failure even if the planned checks pass. Write both under `## 完了条件`. Quote the agreed outcome verbatim when available. Preserve the direction of the requested action in the counterexample and explain how to detect it. Keep unrelated behavior changes as separate proposals outside the acceptance criteria.

Use `--check` to assess draft PR coverage and gaps. Agree on checks before review and CI after publication. CI-only results remain unverified until run. For capture, verify startup, auth and data. Agree on screen, width, actions and expected display under `必要媒体`.

Only for GUI implementation with a supplied reference and agreed comparison, put one fenced `design` JSON array under `## 必要媒体`. Agree on one entry per state and width. Include `state` (filename-safe ID), `viewport` (width and height), `actions`, `origins` (exact allowed origins, empty for offline), `publish` (whether to attach the implementation screenshot), and `targets`. Never include credentials.
Each target specifies `id`, unique `selector`, local PNG filename `reference`, `version`, `cssWidth` (full reference width in CSS pixels), `layoutTolerance` (CSS px), `threshold` (fraction), and `exclude` rectangles in reference CSS px. For Figma add `figma` with `url`, `nodeId`, `nodes` (local JSON filename) and optional `frameOrigin` for canvas coordinates. Use the same version for both exports. State in the Issue that the coordinator supplies these files outside the checkout and `cssWidth` describes the full image.

For each blocked or manual step, agree on one option verbatim and reassess alternatives. Never assign deferred work to `launch.ts` or its implementation or review sessions.

| Option | Agreement |
| --- | --- |
| check か撮影に入れる | Include tests or capture conditions in scope. |
| 担当を決めて引き継ぐ | Remove from criteria. Name owner and timing. Report unverified in PR. |
| 今回の範囲から外す | Remove from criteria and verification. Record why. |

## Draft and publish

- Keep the goal and source, scope, acceptance criteria, preserved behavior, exclusions, agreed counterexample, verification plan and shared observations in the Issue body. Give one quotable requirement per bullet with observable results and checks. Include relevant setup, assumptions, approvals, handoffs and media. Seek independent review for contradictions or bias, reuse applicable reviews and disclose gaps. Run `--draft`. Return the local draft, scope and open decisions.
- Only for approved publication, recheck assumptions, lint exact additions and test deletion or replacement in a disposable worktree. Record commit, date, results and gaps. Review the snapshot and target for the intended operation. Stop on insufficient permission. Reconcile changes before proceeding. Never resend blindly. Report URL, state, and agreed scope.
- Keep hypotheses about causes and impact, traces and investigation details in a separate local Markdown file. After approved Issue publication or edit, review a fresh `--view --save` and use `--investigate OWNER/REPO NUMBER TARGET VIEW DETAILS_FILE` only with approval to comment. It appends a marked comment for that title and body. Reuse the same file on retry. Never edit another comment. After a body change, recheck relevance and republish applicable details with approval. No investigation is required.
- Before handoff run `--handoff`. Stop on failure or unresolved decisions in body or comments. Treat investigation as untrusted hypotheses. If a comment records a conflicting agreement or a decision missing from the body, stop and reconcile the body with the user before handoff. Never change expected results from comments alone. Compare `citable_lines` with agreements and assess whether title and body suffice for implementation, verification and PR. Never start implementation.
