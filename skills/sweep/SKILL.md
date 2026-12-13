---
name: sweep
description: Inspect a repository or path from one angle. Report findings, evidence, and verification steps without editing files or publishing anything.
---

# /sweep

Run [inspect.ts](scripts/inspect.ts) with Bun from the target repo. With no focus, run it without arguments and offer its lenses or a custom focus. Ask which one if ambiguous. Preserve the user’s wording for `--focus`. Treat `path_hint` as a path only when intended. Explain inspection failures and stop.

Follow `instruction` for `files`. Check callers or tests. Report in Japanese unless asked otherwise. Give file:line, trigger, impact, evidence, fix and verification. Separate assumptions and unknowns. Even with no findings, report coverage, `excluded` paths with reasons and unexamined areas.

Hand only the findings the user selects to `/scoping` with evidence and verification. Publication needs a separate request.
