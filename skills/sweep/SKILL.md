---
name: sweep
description: Inspect a repository or path from one angle. Report findings, evidence, and verification steps without editing files or publishing anything.
---

# /sweep

Run [inspect.ts](scripts/inspect.ts) with Bun from the target repo. With no focus, run it without arguments and offer its lenses or a custom focus. Ask which one if ambiguous. Preserve the user’s wording for `--focus`. Treat `path_hint` as a path only when intended. Explain inspection failures and stop.

Use the selected lens on `files` and apply `instruction` when present. Check callers or tests. Report in Japanese unless asked otherwise. Give file:line, trigger, impact, evidence, fix and verification. Separate assumptions and unknowns. Even with no findings, report coverage, `excluded` paths with reasons and unexamined areas.

- `instructions` — Judge each relevant claim separately. `documents` gives paths and bytes for common documentation extensions and .cursorrules. Other files such as extensionless README remain in `files`. Distinguish restatements of code or types, enforceable rules (which check covers what?), human decisions and unresolved claims. Keep mixed documents when only one claim is redundant. A repeated default needs evidence of the tool version, effective settings and behavior without the instruction.
- `simplify` — Treat `modules` as leads. Bun can miss type-only references, `require()` calls and names behind `export *`. Empty results cannot establish that code is unused. Explain how a smaller design preserves inputs, outputs, side effects and failure conditions. Identify gaps such as `parse-failed`.
- `state` — Include implicit contracts beyond flags. Show a transition table or diagram with guards and effects. Ground each invariant in callers, writes or tests and distinguish reachable violations from valid traces and hypothetical states.
- `dead` and `tests` — Keep unique failure detectors, including failure-path effects. A proposed deletion needs a surviving check that detects the same faults under the same inputs.

For any reduction, cite the user goal from a specification or agreement. Check whether omitting the current structure still meets it. If the goal or evidence is unclear, defer the recommendation and say what would resolve it. For each candidate kept, cite the behavior lost or failure no longer prevented without that code, rule or test.

Stay read-only. Describe verification inputs and expected observations. Leave edits, deletions, fault injection, formal verification and blind evaluation for separate work. Hand only the findings the user selects to `/scoping` with evidence and verification. Publication needs a separate request.
