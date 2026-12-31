---
name: use-cli-recall
description: Search past Claude Code and Codex conversations when asked about earlier sessions or when a prior decision, rejected approach or repeated correction could change what to do now.
---

# use-cli-recall

Unless asked to search past sessions, skip the lookup when the current conversation, code or Git history already answers the question.

Check status output first. A missing index can return exit 0. If recall or its index is unavailable, report the gap and continue with available evidence. Leave the index unchanged.

For file history, pair a Claude path lookup with a Codex identifier search. Verify the original exchange and later corrections before citing a decision. An empty search leaves the question open.

In Codex, run commands individually via `exec_command`. Limit escalation to status, search and show when sandboxed and permitted.
