---
name: sweep
description: Inspect a repository or path from one angle. Report findings, evidence, and verification steps without editing files or publishing anything.
---

# /sweep

1. Use one preset or a custom focus. If the user gives several, ask them to choose one.
2. In the target repo, run [inspect.ts](scripts/inspect.ts) as `bun <absolute-script-path> LENS [PATH]`. For a custom focus, replace `LENS` with `--focus "public API complexity"`, passing the user's wording as one argument. Paths are relative to the working directory. Omit the path for the whole repo. Prefix paths that match preset names with `./`.
3. If no focus was given, run the script without arguments. On exit 2, show the returned `lenses` and ask for one preset or custom focus. On any other failure, report the cause and stop.
4. Follow `instruction` for the listed `files` relative to `root`. Check callers or tests for evidence. Leave files and Git history untouched.
5. Report in Japanese unless the user requests another language. For each finding, give `file:line`, trigger, impact, evidence, proposed fix, and verification steps. Label assumptions and unknowns. If there are no findings, state what you checked. If `files` is empty, say no files qualified. List `excluded` paths with reasons and any other unexamined areas.
6. Stop after reporting. Pass only the findings the user selects to `/scoping` with evidence and verification steps. Publishing an issue or PR requires a separate request.
