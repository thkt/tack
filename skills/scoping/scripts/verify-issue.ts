#!/usr/bin/env bun
/// <reference types="node" />

import { isDeepStrictEqual } from "node:util";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nonEmpty,
  objectOf,
  remoteProblem,
  repositoryInfoOf,
} from "../../_lib/repository.ts";
import { check, packageInfo, trace } from "./investigate.ts";
import {
  investigationMarker,
  investigationsOf,
  addsMissingPrefix,
  closingFenceOf,
  issueDraftOf,
  issueFormat,
  openDraftOf,
  requirementsOf,
  viewIssue,
} from "../../_lib/issue.ts";

const args = process.argv.slice(2);
const [operation, repo, parameter] = args;
const usage = new Map([
  ["--check", "REF"],
  ["--trace", "PATH TERM"],
  ["--package", "NAME"],
  ["--draft", "TITLE BODY_FILE"],
  ["--view", "OWNER/REPO NUMBER"],
  ["--search", "OWNER/REPO TERMS"],
  ["--handoff", "OWNER/REPO NUMBER"],
  ["--target", "OWNER/REPO"],
  ["--create", "OWNER/REPO TARGET SEARCH TITLE BODY_FILE"],
  ["--investigate", "OWNER/REPO NUMBER TARGET VIEW DETAILS_FILE"],
  ["--edit", "OWNER/REPO NUMBER TARGET VIEW TITLE BODY_FILE"],
]);
const help = [
  "bun verify-issue.ts",
  "  --help",
  ...Array.from(usage, ([flag, params]) => `  ${flag} ${params}`),
  "  OWNER/REPO ISSUE_URL TITLE BODY_FILE",
  "Omit REF to fetch the default branch. Inspect the script, workflow triggers and job conditions at the returned commit.",
  "--package reads npm registry metadata and root node_modules without installing packages.",
  "--trace follows PATH to its introduction, lists co-added files, PRs and closing Issue references, and searches the checkout for literal TERM.",
  "For publication append --save to --search or --view. Review target and snapshot, then append TITLE BODY_FILE to args only after approval.",
  "Keep the returned temporary directory until verification finishes, then remove it.",
  "After --view --save, use --investigate with the reviewed target and snapshot to append investigation details once.",
  issueFormat,
  "VIEW, SEARCH and TARGET are paths to unchanged JSON snapshots. Quote multiword arguments. Use raw Markdown in BODY_FILE.",
  "Only --create, --edit and --investigate write to GitHub. Confirm approval and Issue access first. Only add a missing title prefix on edit.",
  "--target also accepts ACTOR PERMISSION DEFAULT_BRANCH after OWNER/REPO to recheck access details.",
].join("\n");
if (operation === "--help") {
  console.log(help);
  process.exit(0);
}
const params = usage.get(operation);
const length = params ? params.split(" ").length + 1 : 4;
const save =
  (operation === "--view" || operation === "--search") &&
  args.length === 4 &&
  args[3] === "--save";
const optional =
  save ||
  (operation === "--check" && args.length === 1) ||
  (operation === "--target" && args.length === 5);
if (!args.every(nonEmpty) || (args.length !== length && !optional))
  throw new Error(help);
if (operation === "--package") {
  console.log(JSON.stringify(packageInfo(repo)));
  process.exit(0);
}
if (operation === "--check" || operation === "--trace") {
  console.log(
    JSON.stringify(
      operation === "--check" ? check(repo) : trace(repo, parameter),
    ),
  );
  process.exit(0);
}

function publicationTarget() {
  const problem = remoteProblem(process.cwd(), repo);
  if (problem) throw new Error(problem.detail);
  const info = repositoryInfoOf(repo, process.cwd());
  if ("reason" in info) throw new Error(info.detail);
  const { viewerPermission: permission, defaultBranch } = info;
  if (!nonEmpty(defaultBranch) || !nonEmpty(permission))
    throw new Error("Missing default branch or permission.");
  const actor = execFileSync("gh", ["api", "user", "--jq", ".login"], {
    encoding: "utf8",
  }).trim();
  if (!actor || actor === "null")
    throw new Error(`Unexpected GitHub actor: ${actor}`);
  return { repository: repo, actor, permission, default_branch: defaultBranch };
}

if (operation === "--target") {
  const [, , expected, role, branch] = args;
  const target = publicationTarget();
  if (
    expected &&
    (expected !== target.actor ||
      role !== target.permission ||
      branch !== target.default_branch)
  ) {
    throw new Error("GitHub actor, permission or default branch changed.");
  }
  console.log(JSON.stringify(target));
  process.exit(0);
}

const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const issueFields = "url,title,body,state";
const readIssueData = (params: string[]) =>
  JSON.parse(
    execFileSync("gh", ["issue", ...params], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );

function checkUrl(repository: string, url: string) {
  const target =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/[1-9]\d*$/.exec(url);
  if (target?.[1].toLowerCase() !== repository.toLowerCase())
    throw new Error(`Expected a github.com Issue URL for ${repository}.`);
}

function validateIssue(repository: string, issue: unknown, expected?: string) {
  const value = objectOf(issue);
  if (
    !value ||
    typeof value.url !== "string" ||
    typeof value.title !== "string" ||
    typeof value.body !== "string" ||
    (value.state !== "OPEN" && value.state !== "CLOSED")
  )
    throw new Error("Invalid GitHub Issue.");
  checkUrl(repository, value.url);
  if (expected && value.url.toLowerCase() !== expected.toLowerCase())
    throw new Error(`GitHub returned a different Issue URL than ${expected}.`);
  return {
    ...value,
    url: value.url,
    title: value.title,
    body: value.body,
    state: value.state,
  };
}

function search(terms: string) {
  if (!nonEmpty(terms)) throw new Error("Supply search terms.");
  const issues = readIssueData([
    "list",
    "--repo",
    repo,
    "--state",
    "all",
    "--search",
    terms,
    "--limit",
    "1000",
    "--json",
    issueFields,
  ]);
  if (!Array.isArray(issues) || issues.length >= 1000)
    throw new Error("Incomplete Issue search. Narrow the search terms.");
  const candidates = issues
    .map((issue) => validateIssue(repo, issue))
    .sort((a, b) => a.url.localeCompare(b.url));
  return { repository: repo, terms, issues: candidates };
}

function view() {
  const number = parameter;
  if (!/^[1-9]\d*$/.test(number)) throw new Error("Supply an Issue number.");
  const issue = viewIssue(number, repo, process.cwd(), "scoping");
  if (typeof issue === "string") throw new Error(issue);
  if (!Array.isArray(issue?.comments))
    throw new Error("Missing Issue comments.");
  return { ...validateIssue(repo, issue), comments: issue.comments };
}

function readback(
  repository: string,
  url: string,
  title: string,
  body: string,
  expectedState?: string,
) {
  checkUrl(repository, url);
  const issue = validateIssue(
    repository,
    readIssueData(["view", url, "--json", issueFields]),
    url,
  );
  if (expectedState && issue.state !== expectedState)
    throw new Error(`State mismatch for ${url}.`);
  if (issue.title !== title) throw new Error(`Title mismatch for ${url}.`);
  if (issue.body !== body) throw new Error(`Body mismatch for ${url}.`);
  return { url: issue.url, state: issue.state };
}

function publish(title: string, body: string) {
  const edit = operation === "--edit";
  const [targetFile, snapshotFile] = args.slice(-4);
  const snapshot = readJson(snapshotFile);
  if (!isDeepStrictEqual(publicationTarget(), readJson(targetFile)))
    throw new Error("Publication target changed. Recheck access.");
  const current = edit ? view() : search(snapshot?.terms);
  if (!isDeepStrictEqual(current, snapshot))
    throw new Error(
      "Issue or search results changed. Review the latest version.",
    );
  const command = edit ? ["edit", parameter] : ["create"];
  if (
    "title" in current &&
    title !== current.title &&
    !addsMissingPrefix(current.title, title)
  ) {
    throw new Error("Only add a missing prefix.");
  }
  if (!("title" in current) || title !== current.title)
    command.push("--title", title);
  const result = spawnSync(
    "gh",
    ["issue", ...command, "--repo", repo, "--body-file", "-"],
    { input: body, encoding: "utf8" },
  );
  const reported = result.stdout?.trim();
  const url = "url" in current ? current.url : reported;
  try {
    if (result.status !== 0 || !url)
      throw new Error(
        result.error?.message || result.stderr || "Missing Issue URL.",
      );
    if (reported && reported !== url)
      throw new Error(`Unexpected publication URL: ${reported}`);
    return readback(
      repo,
      url,
      title,
      body,
      "state" in current ? current.state : "OPEN",
    );
  } catch (error) {
    throw new Error(
      `Publication unverified for ${url || repo}. Inspect GitHub before retrying. ${String(error)}`,
    );
  }
}

if (operation === "--investigate") {
  const [, , , target, snapshot, file] = args;
  const detail = readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();
  if (!detail) throw new Error("Supply investigation details.");
  if (!isDeepStrictEqual(publicationTarget(), readJson(target)))
    throw new Error("Publication target changed.");
  const issue = view();
  const prior = readJson(snapshot);
  const contains = (current: typeof issue) =>
    current.title === prior.title &&
    current.body === prior.body &&
    current.url === prior.url &&
    investigationsOf(current.title, current.body, current.comments).includes(
      detail,
    );
  if (!contains(issue)) {
    if (!isDeepStrictEqual(issue, prior) || issue.state !== "OPEN")
      throw new Error("Review the latest open Issue.");
    const input = investigationMarker(issue.title, issue.body) + "\n" + detail;
    spawnSync(
      "gh",
      ["issue", "comment", parameter, "--repo", repo, "--body-file", "-"],
      { input },
    );
    if (!contains(view()))
      throw new Error(
        "Investigation unverified. Inspect GitHub before retrying.",
      );
  }
  console.log(JSON.stringify({ url: issue.url, investigation: "confirmed" }));
  process.exit(0);
}

if (
  operation === "--search" ||
  operation === "--view" ||
  operation === "--handoff"
) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(help);
  if (operation !== "--handoff") {
    const snapshot = operation === "--search" ? search(parameter) : view();
    if (!save) {
      console.log(JSON.stringify(snapshot));
      process.exit(0);
    }
    const target = publicationTarget();
    const dir = mkdtempSync(join(tmpdir(), "scoping-"));
    const targetFile = join(dir, "target.json");
    const snapshotFile = join(dir, "snapshot.json");
    writeFileSync(targetFile, JSON.stringify(target));
    writeFileSync(snapshotFile, JSON.stringify(snapshot));
    const command =
      operation === "--search"
        ? ["--create", repo]
        : ["--edit", repo, parameter];
    console.log(
      JSON.stringify({
        dir,
        target,
        snapshot,
        args: [...command, targetFile, snapshotFile],
      }),
    );
    process.exit(0);
  }
  const issue = view();
  const draft = openDraftOf(parameter, issue);
  if ("reason" in draft) throw new Error(draft.detail);
  const { citable_lines, missing_sections } = requirementsOf(issue.body);
  if (missing_sections.length)
    throw new Error(`Missing requirements in ${missing_sections.join(", ")}.`);
  console.log(JSON.stringify({ issue, ...draft, citable_lines }));
  process.exit(0);
}

const local = operation === "--draft";
const write = operation === "--create" || operation === "--edit";
const [title, bodyFile] = args.slice(-2);
const body = readFileSync(bodyFile, "utf8");
if (local || write) {
  const draft = issueDraftOf(title, body);
  if ("reason" in draft) throw new Error(draft.detail);
  const lines = body.trim().split(/\r\n?|\n/);
  const close = closingFenceOf(lines[0]);
  if (
    close &&
    lines.findIndex((line, i) => i > 0 && close.test(line)) === lines.length - 1
  ) {
    throw new Error("Remove the outer fence from the Issue body.");
  }
  console.log(
    JSON.stringify(
      local ? { ...draft, ...requirementsOf(body) } : publish(title, body),
    ),
  );
} else {
  console.log(JSON.stringify(readback(operation, repo, title, body)));
}
