---
name: use-cli-scout
description: Use scout for web search, supplied URLs, current documentation, and GitHub repository exploration.
---

# use-cli-scout

## When to use

Reach for scout whenever the answer depends on something on the web. It returns the page body itself, so the answer can rest on the primary source. For a supplied URL, use the matching route below before answering.

## Commands

### When a URL is given

`repo-overview` and `repo-read` accept a full URL as well as `owner/repo`.

| URL shape                                     | Command                               |
| --------------------------------------------- | ------------------------------------- |
| `github.com/<owner>/<repo>`                   | `scout repo-overview <url>`           |
| `github.com/<owner>/<repo>/blob/<ref>/<path>` | `scout repo-read <owner/repo> <path>` |
| Slack message or reply permalink              | Slack MCP                             |
| Other web URLs                                | `scout fetch <url>`                   |

For a Slack reply, use `slack_read_thread` with the channel ID and parent `thread_ts`. If the URL omits the parent timestamp, search for the exact permalink with Slack MCP to identify the parent. Match the reply timestamp in the link to the returned message, paging as needed. If Slack MCP is unavailable or lacks access, report that limitation.

### Researching

`-l ja` and `-l en` pin the search language, which is auto by default. Add `--js` for a page that renders through JavaScript, `--raw` for the whole page rather than the extracted article.

For `search` and `research`, write the goal in `--objective` and pass two or three keyword queries of 3-6 words each. In the objective, name the API, identifiers, or terms you expect on the target page, and name the pages to avoid. A query alone ranks pages that match its words, such as READMEs and getting-started guides, first. Restating the query as the objective changes nothing; only what the query leaves out moves the ranking.

| Query shape | Example                                                                                                                                                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- -----|
| Bad         | `scout search "fast-check model-based testing TypeScript"`                                                                                                                                                       |
| Good        | `scout search "fast-check model based testing" "fc.commands modelRun" --objective "fast-check API pages for model-based testing, such as fc.commands and fc.modelRun, not the README or getting-started guides"` |

| What you want     | Command                                                       | What comes back                        |
| ----------------- | ------------------------------------------------------------- | -------------------------------------- |
| Candidate sources | `scout search "<keywords>" "<keywords>" --objective "<goal>"` | One URL per line                       |
| A topic's bodies  | `scout research "<keywords>" --objective "<goal>" -d <1-10>`  | Markdown report over the top N fetched |
| One page's body   | `scout fetch <url>`                                           | Extracted body as Markdown             |

### Walking a GitHub repo

`--ref` selects a branch, tag, or commit SHA.

| Step                                                              | Command                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------ |
| The repo at a glance (description, issues, PRs, releases, README) | `scout repo-overview <owner/repo>`                           |
| File layout                                                       | `scout repo-tree <owner/repo> [-p <dir>] [--pattern '*.rs']` |
| A file's contents                                                 | `scout repo-read <owner/repo> <path> [-l 1-80]`              |

## Prerequisites

| Environment variable | What its absence costs                            |
| -------------------- | ------------------------------------------------- |
| `GITHUB_TOKEN`       | The GitHub rate limit drops; fetching still works |

## Sandbox

Run `search`, `fetch`, `research`, `repo-tree`, `repo-read`, and `repo-overview` outside the sandbox. In Codex, call the command alone through `exec_command` with `sandbox_permissions="require_escalated"`, and put the subcommand right after the command name.

## Pitfalls

`fetch` exits 0 even when the body never arrives. Read [references/fetch-failures.md](references/fetch-failures.md) when any of these shows up in the returned Markdown. The body is short. The table separator rows are gone. Headings run into the body text. Line numbers do not line up. The way around crates.io, builder.aws.com, zenn.dev, GitHub wikis, GitLab, the docs.rs source viewer, and x.com is there too.

## The help output is authoritative

Environment variables, options, the `--json` envelope, exit codes and stdin input live in `scout --help` and `scout <subcommand> --help`. Where help and memory differ, help is right. The Environment section of `scout --help` answers why a run exited 64.
