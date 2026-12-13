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

- Read the script’s `markdown` file with surrounding examples and table notes. The `json` file retains the response. Exit 1 with paths means partial results. Check `degraded_reasons`. Without paths, report the error.
- Check completeness even on exit 0. Read clipped lines locally. Compare missing sections with `--raw`, loading screens or navigation with `--js`.
- Even raw or JSON output can distort escapes, fences, lists and tables. Verify code against the source before removing escapes.

## Source-specific steps

- GitHub — Use a matching checkout or `gh repo view OWNER/REPO`. For blobs and trees resolve the complete ref, including slashes, to a commit. List directories with `gh api -X GET repos/OWNER/REPO/contents/PATH -f ref=SHA`. For files add `-H 'Accept: application/vnd.github.raw+json'` and save the body. Count blank lines (`nl -ba FILE | sed -n '4,8p'`) and cite the commit permalink with the requested range.
- GitHub wiki — `scout fetch --raw https://raw.githubusercontent.com/wiki/<owner>/<repo>/<Page>.md`.
- GitLab — `scout fetch https://gitlab.com/<owner>/<repo>/-/raw/<ref>/<path>`.
- Slack — Use Slack MCP. Find missing parents by exact permalink. Page through `slack_read_thread` with channel ID and parent `thread_ts` until the reply timestamp matches. Report missing access.
- docs.rs line clutter — Read the matching GitHub release. For crates.io 404 after `--js`, fetch `https://docs.rs/crate/<name>/<version>`. Use `latest` only for unversioned requests.
- builder.aws.com title only — `agent-browser open <URL>`, then `agent-browser read`. Retry once at Loading. Start at the first heading.
- zenn.dev — For truncated books, retry and compare line counts and chapter endings. Check stderr. Exit 66 means missing chapter. For bare article or scrap headings, read the next line.

## X

1. For articles try `xr article <URL>`. For exit 2 or posts, save `xr tweet <URL> --thread` as temporary YAML and check success.
2. Run `bun scripts/thread.ts <URL> < thread.yaml` for the author’s posts in order. If selection fails, report it and read the target directly.
3. For trailing `t.co` links or unclear references, use `xr tweet <URL>` on that post to check images and quotes.
4. For speech use `xr tweet <URL> --transcribe`. Allow 600 seconds per download before conversion and transcription. On failure, timeout or missing dependencies, use the post text and report speech as unverified.
