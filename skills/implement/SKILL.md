---
name: implement
description: Implement an agreed GitHub Issue, verify and review changes, or fix an existing PR. Publish a draft and mark it ready only on request. Use /scoping for requirements. Exclude review-only requests.
---

# /implement

Run `scripts/launch.ts` with Bun by absolute path from the target repo outside the sandbox with permission. Stop if permission is missing. Honor prior approvals. Leave edits and publication to the launcher and merging to humans.

## Start

Run `launch.ts start <issue>` with the Issue number or URL. Add `--no-publish` for local work. For inspection only, use `inspect.local` or `inspect.publication` if available, report and stop.

Use the latest title and body. Accept equivalent prose despite `missing_sections`. Refresh start if comments change before agreement. Ask about contradictions, unclear terms or decisions found only in comments. Exclude progress and hypotheses. For PR fixes agree on cause, recurrence risk and tests, lint or capture for selected findings.

Agree on [verification](../scoping/SKILL.md#verification-agreement) and owners before publication, after publication and after merge. Allow `check: null` for CI-only verification. Arrange prerequisites or alternatives for unavailable mandatory checks. Return to `/scoping` only to change requirements, scope or acceptance criteria. Update Issues only on request.

At agreement use `--provider` if specified. Supply `--description` when in `required_flags` (2–4 lowercase alphanumeric words joined by hyphens). From `optional_flags` add `--require-check` for mandatory local checks, `--capture` for UI changes or required media, and `--allow-publish` only on explicit reversal of a publication ban.

## Follow the latest result

Apply `next.action` and `next.condition` together. Use only the matching `next.args` array. Never invent or reuse confirmations. Run long tasks in the background and wait without polling.

| Action        | Decision                                        |
| ------------- | ----------------------------------------------- |
| start, resume | Proceed within permission once conditions hold. |
| verify        | Establish the requested facts first.            |
| ask           | Wait for a human even with arguments.           |
| retry         | Resolve the cause first.                        |
| scoping       | Revisit only the affected agreement.            |
| report        | Report and stop.                                |

Read [operations](operations.md) for runtime restrictions, stops, interruptions, review decisions, capture or publication. Only a publication request authorizes draft and ready. Never resend an uncertain write. Escalate missing or conflicting records, uncertainty or two consecutive stops for the same reason.

## Report

Use `local_report` when available. Show evidence of the user outcome and test the agreed counterexample. If reproduced, acceptance fails even with green checks. Mark missing evidence unverified. Include pre/post-publication results, decisions beyond the Issue and remaining work by owner. From `summary.report`, list limitations and improvements separately.

Investigate [recurrence across PRs](recurrence.md) only on explicit request.
