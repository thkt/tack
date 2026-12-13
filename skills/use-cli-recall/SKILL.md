---
name: use-cli-recall
description: Find past decisions, recurring problems and context for unfamiliar files in indexed Claude Code and Codex sessions.
---

# use-cli-recall

Use recall for past decisions (「前に」「あの時」), vague references (「あの件」) and repeated mistakes (「また同じ」).

## Search

On first contact with a file, look up its module and key identifiers with `ugrep` or `bfs` while running both searches separately.

- Claude Code — `recall search --file <path>`
- Codex — `recall search "<日本語 English>" --source codex`. Adding `--file` can silently return zero hits.

For a recurring problem, search by topic across both sources while looking for similar code.

Use Japanese and English together from the first topic query, e.g. `recall search "認証処理 authentication"`. FTS5 trigrams miss terms shorter than three characters, and embeddings can miss translations (thkt/recall#51). For empty or weak results, rewrite with synonyms or related terms and retry once (thkt/recall#25).

Read the original exchange using the session ID and any `--chunk` and `--window` values shown under `inspect`. Use `recall show <session-id>` for the full context. Trust `recall --help` and `recall <subcommand> --help` for commands and filters.

## Sandbox

Run only `search`, `show`, and `status` outside the sandbox under this exception. In Codex, run each command alone via `exec_command`. Put the subcommand immediately after `recall`, including explicit `recall search`. In a Codex sandbox, use `sandbox_permissions="require_escalated"`. If policy blocks escalation, report the limitation.

`index`, `rebuild`, `classify`, `doctor --fix`, and `model download` are excluded.
