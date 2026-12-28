---
name: use-cli-scout
description: Use scout for web search, supplied URLs, current documentation, and reading original sources.
---

# use-cli-scout

Check `scout --help` once per task and `scout <subcommand> --help` before first use. Installed help takes precedence.

Run data requests outside the sandbox. In Codex, request `sandbox_permissions="require_escalated"` only when sandboxed and permitted. Run direct `scout <subcommand>` calls alone.

## Find and read

Use `scout search "query"` for candidates. For Parallel, give 2–3 short queries and specify expected APIs and exclusions in `--objective`. Read supplied links and sources you cite. Reuse current copies matching the URL and version.

For ordinary pages run `scout fetch "<url>" --json`. For large pages or retries, redirect stdout to a fresh temporary file per attempt. Read `data.markdown` from that response. Reject malformed JSON and missing or blank Markdown.

Check the exit status, stderr, `degraded` and `notes`. Report failures and incomplete results. Compare missing content with `--raw` or dynamic pages with `--js`. Check clipped lines, code, escapes and tables against the original.

## Source-specific steps

- GitHub — Use a matching checkout or `gh repo view OWNER/REPO`. Resolve the full ref (including slashes) to a commit. Read at that SHA with `gh api`, count blank lines and cite a permalink with the requested range.
- Slack — Use Slack MCP. Find missing parents by exact permalink and page through `slack_read_thread` until the reply timestamp matches. Report missing access.
- Truncated articles — Check the source and final lines. For API docs, match the dependency version before relying on a release or raw source.

## X

1. For articles try `xr article <URL>`. For posts or exit 2, check `xr tweet --help`. Use `xr tweet <URL> --thread --author-only` when supported.
2. Otherwise run `xr tweet <URL> --thread`. Match the requested ID against each post's ID or URL and read all posts by that author in order. If the command fails, the target is missing or its author is unknown, report the gap and try `xr tweet <URL>` directly.
3. For trailing `t.co` links or unclear references, use `xr tweet <URL>` on that post to check images and quotes.
4. For speech use `xr tweet <URL> --transcribe`. Allow 600 seconds per download before conversion and transcription. On failure, timeout or missing dependencies, use the post text and report speech as unverified.
