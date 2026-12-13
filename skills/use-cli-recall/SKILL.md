---
name: use-cli-recall
description: Find past decisions, recurring problems and context for unfamiliar files in indexed Claude Code and Codex sessions.
---

# use-cli-recall

For an unfamiliar file, search its module and identifiers with `ugrep` or `bfs` alongside both commands below. For recurring problems or past decisions, search by topic across both sources.

- Claude Code — `recall search --file <path>`
- Codex — `recall search "<日本語 English>" --source codex`. Omit `--file` or results may silently disappear.

Start topic queries in Japanese and English. For a file, include its module or identifier. Trigrams miss terms under three characters and embeddings can miss translations (thkt/recall#51). If results are weak or empty, retry once with related terms (thkt/recall#25).

Read the original exchange with the result’s `inspect` command, including any `--chunk` and `--window`. Use `recall show <session-id>` for full context. Check installed help for commands and filters.

## Sandbox

Only `search`, `show` and `status` qualify for running outside the sandbox. In Codex, run each alone via `exec_command`, with the subcommand immediately after `recall`. In a sandbox, request `sandbox_permissions="require_escalated"` if allowed. Report access errors separately from zero results.
