#!/usr/bin/env bun
/// <reference types="node" />

import { isDeepStrictEqual, promisify } from "node:util";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { nonEmpty, remoteProblem } from "../../_lib/repository.ts";
import {
  checkUrl,
  validateIssue,
  publicationResult,
  readyHandoff,
  publicationCommand,
  reviewId,
  searchSummary,
} from "./publication.ts";
import { check, packageInfo, trace } from "./investigate.ts";
import {
  investigationMarker,
  investigationsOf,
  checkedDraft,
  issueFormat,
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
  ["--publish", "REVIEW ID"],
  ["--investigate", "OWNER/REPO NUMBER REVIEW ID DETAILS_FILE"],
]);
const help = [
  "bun verify-issue.ts",
  "  --help",
  ...Array.from(usage, ([flag, params]) => `  ${flag} ${params}`),
  "  OWNER/REPO ISSUE_URL TITLE BODY_FILE",
  "Omit REF to fetch the default branch. Inspect the script, workflow triggers and job conditions at the returned commit.",
  "--package reads npm registry metadata and root node_modules without installing packages.",
  "Repeat PATH TERM pairs to share commit lookups. --trace follows PATH to its introduction, lists co-added files, PRs and closing Issue references, and searches the checkout for literal TERM.",
  "For creation or edit append --save TITLE BODY_FILE to --search or --view. Check requirements, target and snapshot. A create or edit request authorizes that action. Wait for a preview decision only when requested. Run returned args unchanged. Re-save legacy snapshots.",
  "Search returns excerpts. Use --view for plausible or unclear candidates. --publish checks the original body file and the full snapshot. Never reuse a submitted review.",
  "Keep the returned temporary directory until verification finishes, then remove it.",
  "For a comment use --view OWNER/REPO NUMBER --save, review target and snapshot, then append DETAILS_FILE to returned --investigate args after approval.",
  issueFormat,
  "REVIEW is the saved JSON file. ID binds it to the reviewed operation. An immediate handoff is included when eligible. Quote multiword arguments. Use raw Markdown in BODY_FILE.",
  "Only --publish and --investigate write to GitHub. Confirm approval and Issue access first. Only add a missing title prefix on edit.",
  "--target also accepts ACTOR PERMISSION DEFAULT_BRANCH after OWNER/REPO to recheck access details.",
].join("\n");
if (operation === "--help") {
  console.log(help);
  process.exit(0);
}
const params = usage.get(operation);
const length = params ? params.split(" ").length + 1 : 4;
const saveDraft =
  (operation === "--view" || operation === "--search") &&
  args.length === 6 &&
  args[3] === "--save";
const save =
  saveDraft ||
  (operation === "--view" && args.length === 4 && args[3] === "--save");
const optional =
  (operation === "--trace" && args.length > 3 && args.length % 2 === 1) ||
  save ||
  (operation === "--check" && args.length === 1) ||
  (operation === "--target" && args.length === 5);
if (
  (!params && operation?.startsWith("--")) ||
  !args.every(nonEmpty) ||
  (args.length !== length && !optional)
)
  throw new Error(help);
if (operation === "--package") {
  console.log(JSON.stringify(packageInfo(repo)));
  process.exit(0);
}
if (operation === "--check" || operation === "--trace") {
  console.log(
    JSON.stringify(
      operation === "--check" ? check(repo) : await trace(args.slice(1)),
    ),
  );
  process.exit(0);
}

const execute = promisify(execFile);
async function publicationTarget(repo: string) {
  const problem = remoteProblem(process.cwd(), repo);
  if (problem) throw new Error(problem.detail);
  const [owner, name] = repo.split("/");
  const { stdout } = await execute(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      "query=query($owner:String!,$name:String!){viewer{login} repository(owner:$owner,name:$name){nameWithOwner viewerPermission defaultBranchRef{name}}}",
      "-f",
      "owner=" + owner,
      "-f",
      "name=" + name,
    ],
    { encoding: "utf8" },
  );
  const response = JSON.parse(stdout);
  const info = response?.data?.repository;
  const actor = response?.data?.viewer?.login;
  const permission = info?.viewerPermission;
  const defaultBranch = info?.defaultBranchRef?.name;
  if (
    response?.errors?.length ||
    info?.nameWithOwner !== repo ||
    !nonEmpty(actor) ||
    actor === "null" ||
    !nonEmpty(permission) ||
    !nonEmpty(defaultBranch)
  )
    throw new Error(
      "Cannot verify GitHub repository, actor, default branch or permission.",
    );
  return { repository: repo, actor, permission, default_branch: defaultBranch };
}

if (operation === "--target") {
  const [, , expected, role, branch] = args;
  const target = await publicationTarget(repo);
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

function search(repo: string, terms: string) {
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

function view(repo: string, number: string) {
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
  const fields = expectedState ? issueFields + ",comments" : issueFields;
  return publicationResult(
    repository,
    readIssueData(["view", url, "--json", fields]),
    url,
    title,
    body,
    expectedState,
  );
}

function readReview(file: string, id: string) {
  const review = readJson(file);
  if (reviewId(review) !== id)
    throw new Error("Review or snapshot does not match. Repeat --save.");
  return review;
}

function refresh<T>(repo: string, read: () => T) {
  return Promise.all([publicationTarget(repo), Promise.resolve().then(read)]);
}

async function publish(file: string, id: string) {
  const { target, snapshot, operation, number, draft } = readReview(file, id);
  if (!draft || (operation !== "--create" && operation !== "--edit"))
    throw new Error("Repeat --save with a draft.");
  const { title } = draft;
  const body = readFileSync(draft.file, "utf8");
  checkedDraft(title, body);
  if (reviewId(body) !== draft.digest)
    throw new Error("Draft changed. Repeat --save.");
  const repo = target.repository;
  const [actual, current] = await refresh(repo, () =>
    operation === "--edit" ? view(repo, number) : search(repo, snapshot.terms),
  );
  if (!isDeepStrictEqual(target, actual))
    throw new Error("Publication target changed. Recheck access.");
  if (!isDeepStrictEqual(current, snapshot))
    throw new Error(
      "Issue or search results changed. Review the latest version.",
    );
  const command = publicationCommand(title, current, number);
  if ("--" + command[0] !== operation) throw new Error("Operation mismatch.");
  try {
    writeFileSync(file + ".submitted", id, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error(
      "Review already submitted. Inspect GitHub before saving again.",
    );
  }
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
  const [, , , review, id, file] = args;
  const detail = readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();
  if (!detail) throw new Error("Supply investigation details.");
  const saved = readReview(review, id);
  if (
    saved.operation !== "--investigate" ||
    saved.number !== parameter ||
    saved.target.repository !== repo
  )
    throw new Error("Repeat --save for this comment.");
  const prior = saved.snapshot;
  const [target, issue] = await refresh(repo, () => view(repo, parameter));
  if (!isDeepStrictEqual(target, saved.target))
    throw new Error("Publication target changed.");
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
    if (!contains(view(repo, parameter)))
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
    const [, , , , title, file] = args;
    const body = saveDraft ? readFileSync(file, "utf8") : undefined;
    const details = body === undefined ? undefined : inspectDraft(title, body);
    const number = operation === "--view" ? parameter : undefined;
    const read = () =>
      number === undefined ? search(repo, parameter) : view(repo, number);
    const [target, snapshot] = save
      ? await refresh(repo, read)
      : [null, read()];
    const display = "issues" in snapshot ? searchSummary(snapshot) : snapshot;
    if (!target) {
      console.log(JSON.stringify(display));
      process.exit(0);
    }
    const action = !saveDraft
      ? "--investigate"
      : operation === "--search"
        ? "--create"
        : "--edit";
    const review = {
      operation: action,
      target,
      snapshot,
      number,
      ...(body !== undefined && {
        draft: { title, file: resolve(file), digest: reviewId(body) },
      }),
    };
    const dir = mkdtempSync(join(tmpdir(), "scoping-"));
    const path = join(dir, "review.json");
    writeFileSync(path, JSON.stringify(review));
    console.log(
      JSON.stringify({
        dir,
        operation: action,
        target,
        snapshot: display,
        ...details,
        ...(saveDraft && { draft: { title, body } }),
        args: saveDraft
          ? ["--publish", path, reviewId(review)]
          : [action, repo, parameter, path, reviewId(review)],
      }),
    );
    process.exit(0);
  }
  const handoff = readyHandoff(view(repo, parameter));
  if ("detail" in handoff) throw new Error(handoff.detail);
  console.log(JSON.stringify(handoff));
  process.exit(0);
}

function inspectDraft(title: string, body: string) {
  return { ...checkedDraft(title, body), ...requirementsOf(body) };
}

if (operation === "--publish") {
  const [, file, id] = args;
  console.log(JSON.stringify(await publish(file, id)));
  process.exit(0);
}
const [title, bodyFile] = args.slice(-2);
const body = readFileSync(bodyFile, "utf8");
if (operation === "--draft") {
  console.log(JSON.stringify(inspectDraft(title, body)));
} else {
  console.log(JSON.stringify(readback(operation, repo, title, body)));
}
