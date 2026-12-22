---
name: use-cli-scout
description: Use scout for web search, supplied URLs, current documentation, and reading original sources.
---

# use-cli-scout

Check `scout --help` once per task and `scout <subcommand> --help` before first use. Installed help takes precedence. Run scripts from this skill directory.

Run data requests outside the sandbox. In Codex, request `sandbox_permissions="require_escalated"` only when sandboxed and permitted. Run direct `scout <subcommand>` calls alone.

## Find and read

Use `scout search "query"` for candidates. For Parallel, give 2–3 short queries and specify expected APIs and exclusions in `--objective`. Read supplied links and sources you cite. Reuse current copies matching the URL and version.

For ordinary pages run `bun scripts/fetch.ts <url>`. If only direct Scout calls are authorized, use `scout fetch <url> --json` and read `data.markdown`.

Read the saved Markdown in context. Report failures and investigate `partial`, `degraded_reasons` and clipped lines. Compare missing content with `--raw` or dynamic pages with `--js`. Check code, escapes and tables against the original.

## Source-specific steps

- GitHub — Use a matching checkout or `gh repo view OWNER/REPO`. Resolve the full ref (including slashes) to a commit. Read at that SHA with `gh api`, count blank lines and cite a permalink with the requested range.
- Slack — Use Slack MCP. Find missing parents by exact permalink and page through `slack_read_thread` until the reply timestamp matches. Report missing access.
- Truncated articles — Check the source and final lines. For API docs, match the dependency version before relying on a release or raw source.

## X

1. For articles try `xr article <URL>`. For exit 2 or posts, save `xr tweet <URL> --thread` as temporary YAML and check success.
2. Run `bun scripts/thread.ts <URL> < thread.yaml`. If selection fails, report it and read the target directly.
3. For trailing `t.co` links or unclear references, use `xr tweet <URL>` on that post to check images and quotes.
4. For speech use `xr tweet <URL> --transcribe`. Allow 600 seconds per download before conversion and transcription. On failure, timeout or missing dependencies, use the post text and report speech as unverified.
