---
name: use-cli-scout
description: Use scout for web search, supplied URLs, current documentation, and GitHub repository exploration.
---

# use-cli-scout

Read `scout --help` once per task and `scout <subcommand> --help` before first using each subcommand. Installed help takes precedence over examples.

Run scout data requests outside the sandbox. In Codex, use `exec_command` with `sandbox_permissions="require_escalated"`. Run each command alone with the subcommand immediately after `scout`.

## Finding sources

For Parallel, use 2–3 short queries. In `--objective`, name expected APIs and pages to exclude, e.g. “Find fast-check API docs for fc.commands and fc.modelRun, excluding READMEs and tutorials.”

## Supplied URLs

Read the linked source before answering.

- GitHub — Use `repo-overview` for repositories, `repo-read` for `/blob/` and `repo-tree` for `/tree/`. Preserve the full branch, tag or SHA with `--ref`. Resolve ambiguous branch names containing slashes before splitting the path. Use `-l 42-42` for `#L42` (`-l 42` returns the first 42 lines) and `-l 4-8` for `#L4-L8`. Cite scout's printed line numbers.
- GitHub wikis — `scout fetch --raw https://raw.githubusercontent.com/wiki/<owner>/<repo>/<Page>.md` to avoid losing content.
- GitLab files — `scout fetch https://gitlab.com/<owner>/<repo>/-/raw/<ref>/<path>`.
- Slack — Use Slack MCP. For replies, call `slack_read_thread` with channel ID and parent `thread_ts`. Find missing parent timestamps by searching Slack for the exact permalink. Page until the reply timestamp matches. Report unavailable MCP or missing access.
- X — Follow the steps below.
- Other pages — `scout fetch <url>`.

## Missing or distorted content

Check the body even on exit 0. Watch for escaped code (`=\>`), doubled fences, broken lists and missing table separators. Neither `--raw` nor `--json` guarantees literal text. Verify escapes before removing them. Backticks can make reconstruction ambiguous.

- docs.rs source cluttered with line links — Use `repo-read` on the matching GitHub release.
- crates.io returns 404 even with `--js` — Fetch `https://docs.rs/crate/<name>/<version>`. Use `latest` only for an unversioned request.
- builder.aws.com returns only a title — Run `agent-browser open <URL>`, then `agent-browser read`. Retry once at `Loading`. Start at the first heading.
- zenn.dev book cuts off despite success — Retry and compare line counts and chapter endings. Keep stderr visible. Exit 66 means the chapter was not found.
- zenn.dev article or scrap has a bare heading marker — Read the next line for its title.

## X posts and articles

1. Run `xr article <URL>` for articles. For posts or exit 2 (article missing), save the output of `xr tweet <URL> --thread` to a temporary YAML file. Check the exit status before continuing.
2. From this skill directory, run `bun scripts/thread.ts <URL> < thread.yaml` with the saved file. It returns all posts by the requested author in thread order. If the target or author is missing (including `@unknown`), report the gap and read the requested post directly.
3. Threads can omit images and quoted posts. If text ends in a `t.co` link or a reference is unclear, run `xr tweet <URL>` for that specific post without `--thread`.
4. For speech in an attached video, run `xr tweet <URL> --transcribe`. Allow up to 600 seconds per download before conversion and transcription. If ffmpeg, whisper-cli or the local model is unavailable, or download or transcription fails or times out, use the post text and say the speech could not be verified.
