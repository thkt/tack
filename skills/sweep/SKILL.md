---
name: sweep
description: Inspect a repository or path from one angle. Report findings, evidence, and verification steps without editing files or publishing anything.
---

# /sweep

Run [inspect.ts](scripts/inspect.ts) with Bun from the target repo. Use one preset or `--focus` with the user's exact wording, optionally followed by a path. With no focus, run without arguments and offer the returned lenses or a custom focus. Ask the user to resolve multiple choices. Use `path_hint` only for an intended path. Stop on inspection failure and explain why.

Follow `instruction` for `files` under `root`. Check callers or tests. Report in Japanese unless asked otherwise. Give file:line, trigger, impact, evidence, fix and verification. Separate assumptions and unknowns. State coverage even without findings, including `excluded` paths with reasons and unexamined areas.

Stop at the report. Hand only the findings the user selects to `/scoping` with evidence and verification. Publication needs a separate request.
