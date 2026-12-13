---
name: use-cli-recall
description: Find past decisions, recurring problems and context for unfamiliar files in indexed Claude Code and Codex sessions.
---

# use-cli-recall

- Unfamiliar files — Search identifiers with `ugrep` or `bfs` alongside `recall search --file <path>` (Claude Code) and `recall search <identifier> --source codex`. Never combine Codex with `--file`.
- Topics and decisions — Use `recall search <query>` across both sources. Prefer terms of three or more characters.
- Known exchanges — Use literal search (`recall search '"Orion"'`) only if installed help confirms it skips the model.

If inconclusive, keep filters and try plain searches until sufficient. Search a distinctive name alone, then synonyms or translations (Japanese and English separately). For 10 results, retry the original with `--limit 20`.

Verify the original before citing. Use the full `inspect` command for one exchange. For decisions, conflicts or gaps, read each relevant `recall show <session-id>` in full. Compare dates, corrections and reversals. After a confirmed rename, search the new name alone and verify subject and scope.

Only `search`, `show` and `status` qualify outside the sandbox. In Codex run each `recall <subcommand>` alone via `exec_command`. When sandboxed, request `sandbox_permissions="require_escalated"` if allowed. Distinguish access errors from zero results.
