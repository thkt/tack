---
name: sweep
description: Inspect a repository or path from one angle. Report findings, evidence, and verification steps without editing files or publishing anything.
---

# /sweep

Run [inspect.ts](scripts/inspect.ts) with Bun in the target repo. Without a focus, run it without arguments and offer the lenses or a custom focus. Clarify ambiguity. Preserve the wording of `--focus`. Use `path_hint` only for intended paths. Stop and explain inspection failures.

Apply the lens and any `instruction` to `files`. Check callers and tests. Report in Japanese unless asked otherwise. Give file:line, trigger, impact, evidence, fix and verification. Separate assumptions and unknowns. Always state coverage, `excluded` paths with reasons and unexamined areas.

- `instructions` — Judge claims individually against code, checks and human decisions. Keep unique guidance. Look beyond `documents` for extensionless files. Verify defaults against the version, effective settings and behavior without the rule.
- `simplify` — `modules` can miss types, `require()` and re-exports. Report `parse-failed` gaps. Explain how inputs, outputs, side effects and failures are preserved.
- `state` — Include implicit contracts. Show transitions, guards and effects in a table or diagram. Ground invariants in callers, writes or tests. Distinguish reachable violations from valid or hypothetical traces.
- `dead` and `tests` — Identify what still detects the same faults and failure effects under the same inputs.

For reductions cite the agreed goal and show why it still holds. For retained items identify what would break. Defer uncertain recommendations and say how to resolve them.

Stay read-only. Describe verification inputs and expected results. Hand only the findings the user selects to `/scoping` with evidence and verification. Publication needs a separate request.
