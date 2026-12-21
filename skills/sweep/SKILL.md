---
name: sweep
description: Inspect a repository or path from one angle. Report findings, evidence, and verification steps without editing files or publishing anything.
---

# /sweep

Run [inspect.ts](scripts/inspect.ts) with Bun from the target repo. With no focus, run it without arguments and offer its lenses or a custom focus. Ask which one if ambiguous. Preserve the user’s wording for `--focus`. Treat `path_hint` as a path only when intended. Explain inspection failures and stop.

Follow `instruction` for `files`. Check callers or tests. Report in Japanese unless asked otherwise. Give file:line, trigger, impact, evidence, fix and verification. Separate assumptions and unknowns. Even with no findings, report coverage, `excluded` paths with reasons and unexamined areas.

For any reduction, cite the user goal from a specification or agreement. Check whether omitting the current structure still meets it. If the goal or evidence is unclear, defer the recommendation and say what would resolve it. For each candidate kept, cite the behavior lost or failure no longer prevented without that code, rule or test.

Stay read-only. Describe verification inputs and expected observations. Leave edits, deletions, fault injection, formal verification and blind evaluation for separate work. Hand only the findings the user selects to `/scoping` with evidence and verification. Publication needs a separate request.
