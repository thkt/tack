# OUTCOME

## Outcome state

### Behavior

- Claude Code と Codex が、同じ全体の指示、rules、skill を tack の 1 か所から読み、同じ手順で作業を進める。
- thkt が合意した Issue を渡すと、coding agent が人に問わずに実装、検証、レビューを進め、CI が通った PR として返す。

## Non-goals

- Claude Code だけの設定（`settings.json`、hooks、plugin、agent の定義、`skills/synced/`）は扱わない。

## Constraints

- skill と rules は、Claude Code と Codex の両方で読める書き方に限る。frontmatter は `name` と `description` だけにし、host に固有の語を使わない。
- 各 host への配置は、`~/.claude`、`~/.agents`、`~/.codex` から tack への symlink で行う。
