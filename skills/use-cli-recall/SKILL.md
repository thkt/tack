---
name: use-cli-recall
description: Find past decisions, recurring problems and context for unfamiliar files in indexed Claude Code and Codex sessions.
---

# use-cli-recall

For unfamiliar files, look up the module and identifiers with `ugrep` or `bfs` alongside both searches.

- Claude Code — `recall search --file <path>`
- Codex — `recall search <module-or-identifier> --source codex`. Omit `--file` because it excludes Codex sessions.

For topics and decisions, use plain `recall search <query>` across both sources. For one known exchange, use literal search (e.g. `recall search '"Orion"'`) only if installed help confirms it skips the model. Otherwise prefer a term of at least three characters.

If evidence is weak, keep the filters and try plain searches until sufficient (thkt/recall#25, #51).

1. Search a distinctive name from an excerpt alone.
2. Try synonyms or translations, searching Japanese and English separately.
3. If the original returned 10 results, rerun it with `--limit 20`.

Verify excerpts before citing them. For a specific exchange, run its complete `inspect` command. For final decisions, conflicts or gaps, read each relevant `recall show <session-id>` in full and compare dates, corrections and reversals. After a confirmed rename, always search the new name alone and verify the subject and scope. A proposal or similar name alone is insufficient.

## Sandbox

Only `search`, `show` and `status` qualify for running outside the sandbox. In Codex, run each alone via `exec_command`, with the subcommand immediately after `recall`. In a sandbox, request `sandbox_permissions="require_escalated"` if allowed. Report access errors separately from zero results.
