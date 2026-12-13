---
name: use-cli-scout
description: Use scout for web search, supplied URLs, current documentation, and reading original sources.
---

# use-cli-scout

Read `scout --help` once per task and `scout <subcommand> --help` before first using each subcommand. Installed help takes precedence over examples.

Run data requests outside the sandbox. In Codex, request `sandbox_permissions="require_escalated"` only when sandboxing is active and escalation is allowed. Run direct Scout commands alone with the subcommand immediately after `scout`.

Use `scout search "query"` to find candidates. Read each source before citing it. Reuse saved text when the URL, version and freshness match.

For Parallel, use 2–3 short queries. In `--objective`, name expected APIs and pages to exclude, e.g. “Find fast-check API docs for fc.commands and fc.modelRun, excluding READMEs and tutorials.”

## Supplied URLs

- GitHub — Use a matching local checkout or `gh`. For repositories use `gh repo view OWNER/REPO`. For `/blob/` and `/tree/`, resolve the full branch, tag or SHA (including slashes) to a commit before reading. Use `gh api -X GET repos/OWNER/REPO/contents/PATH -f ref=SHA` to list a directory. For files add `-H 'Accept: application/vnd.github.raw+json'` and save the body. For `#L4-L8`, run `nl -ba FILE | sed -n '4,8p'` to count blank lines too. Cite the commit permalink with the requested line range.
- GitHub wikis — `scout fetch --raw https://raw.githubusercontent.com/wiki/<owner>/<repo>/<Page>.md` to avoid losing content.
- GitLab files — `scout fetch https://gitlab.com/<owner>/<repo>/-/raw/<ref>/<path>`.
- Slack — Use Slack MCP. For replies, call `slack_read_thread` with channel ID and parent `thread_ts`. Find missing parent timestamps by searching Slack for the exact permalink. Page until the reply timestamp matches. Report unavailable MCP or missing access.
- X — Follow the steps below.
- Other pages — From this skill directory, run `bun scripts/fetch.ts <url>`. If only direct Scout calls are authorized, run `scout fetch <url> --json` alone and read `data.markdown`.

## Read the result

The script saves the original JSON and full Markdown in a fresh temporary directory. Read the returned `markdown` path, including nearby examples and table notes. Use `json` for metadata. Exit 1 with paths means a partial result. Check `degraded_reasons`. Without paths, report the error.

Check content even on exit 0. For truncated lines, read another slice locally. For missing sections retry with `--raw`, for loading screens or navigation alone with `--js`. Compare both versions.

If Lightpanda exits before announcing DevTools, check `which -a lightpanda` and each candidate’s `version`. When 0.3.5 shadows a trusted 1.0.6, set `SCOUT_LIGHTPANDA=/path/to/lightpanda` for Scout commands in this task. Reuse that choice on subsequent calls.

Watch for escaped code (`=\>`), doubled fences, broken lists and missing table separators. Neither `--raw` nor `--json` guarantees literal text. Verify escapes before removing them. Backticks can make reconstruction ambiguous.

- docs.rs source cluttered with line links — Read the file at the matching GitHub release as above.
- crates.io returns 404 even with `--js` — Fetch `https://docs.rs/crate/<name>/<version>`. Use `latest` only for an unversioned request.
- builder.aws.com returns only a title — Run `agent-browser open <URL>`, then `agent-browser read`. Retry once at `Loading`. Start at the first heading.
- zenn.dev book cuts off despite success — Retry and compare line counts and chapter endings. Keep stderr visible. Exit 66 means the chapter was not found.
- zenn.dev article or scrap has a bare heading marker — Read the next line for its title.

## X posts and articles

1. Run `xr article <URL>` for articles. For posts or exit 2 (article missing), save the output of `xr tweet <URL> --thread` to a temporary YAML file. Check the exit status before continuing.
2. From this skill directory, run `bun scripts/thread.ts <URL> < thread.yaml` with the saved file. It returns all posts by the requested author in thread order. If the target or author is missing (including `@unknown`), report the gap and read the requested post directly.
3. Threads can omit images and quoted posts. If text ends in a `t.co` link or a reference is unclear, run `xr tweet <URL>` for that specific post without `--thread`.
4. For speech in an attached video, run `xr tweet <URL> --transcribe`. Allow up to 600 seconds per download before conversion and transcription. If ffmpeg, whisper-cli or the local model is unavailable, or download or transcription fails or times out, use the post text and say the speech could not be verified.
