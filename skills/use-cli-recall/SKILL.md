---
name: use-cli-recall
description: Find past decisions, recurring problems and context for unfamiliar files in indexed Claude Code and Codex sessions.
---

# use-cli-recall

Search unfamiliar files locally with `ugrep` or `bfs` and in both histories. Use `recall search --file <path>` for Claude and `recall search <identifier> --source codex` for Codex. For topics start with `recall search <query>`. Retry capped results with `--limit 20`, gaps with distinctive names, synonyms and separate Japanese and English queries. Follow renames after verifying scope.

Verify the original before citing. Run the returned inspect command for one exchange. For decisions, conflicts or gaps, read relevant sessions in full with `recall show <session-id>`. Check dates, corrections and reversals.

In Codex run each call alone via `exec_command`. Only search, show and status qualify outside the sandbox. Request escalation only when sandboxed and allowed. Distinguish denied access from no matches.
