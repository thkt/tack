#!/usr/bin/env bun
/// <reference types="node" />

import { isDeepStrictEqual, promisify } from "node:util";
import { execFile, spawnSync } from "node:child_process";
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
import { batches, check, packageInfo, trace } from "./investigate.ts";
import {
  investigationMarker,
  investigationsOf,
  checkedDraft,
  issueFormat,
  requirementsOf,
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
  ["--save", "REVIEW ID TITLE BODY_FILE"],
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
  "For creation or edit append --save to --search or single --view. Append TITLE BODY_FILE to returned prepare arguments locally, or supply both directly after --save on the first read. Check target, snapshot and requirements. Run returned --publish args unchanged once.",
  "Search returns excerpts. Use --view with comma-separated numbers for full candidates in order. Publication checks the original body file and full snapshot.",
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
const save =
  (operation === "--view" || operation === "--search") &&
  args[3] === "--save" &&
  (args.length === 4 || args.length === 6);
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

const issueFields = "url,title,body,state";
async function readIssueData(params: string[]) {
  const { stdout } = await execute("gh", ["issue", ...params], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

async function search(repo: string, terms: string) {
  if (!nonEmpty(terms)) throw new Error("Supply search terms.");
  const issues = await readIssueData([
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

async function view(repo: string, number: string) {
  if (!/^[1-9]\d*$/.test(number)) throw new Error("Supply an Issue number.");
  const fields = issueFields + ",comments";
  const data = await readIssueData([
    "view",
    number,
    "--repo",
    repo,
    "--json",
    fields,
  ]);
  const issue = validateIssue(
    repo,
    data,
    `https://github.com/${repo}/issues/${number}`,
  );
  if (!Array.isArray(data.comments)) throw new Error("Missing Issue comments.");
  return { ...issue, comments: data.comments as unknown[] };
}

async function readback(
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
    await readIssueData(["view", url, "--json", fields]),
    url,
    title,
    body,
    expectedState,
  );
}

function readReview(file: string, id: string) {
  const review = JSON.parse(readFileSync(file, "utf8"));
  if (reviewId(review) !== id)
    throw new Error("Review or snapshot does not match. Repeat --save.");
  return review;
}

async function recheck<T extends Promise<unknown>>(
  target: Awaited<ReturnType<typeof publicationTarget>>,
  current: T,
) {
  const [actual, data] = await Promise.all([
    publicationTarget(target.repository),
    current,
  ]);
  if (!isDeepStrictEqual(target, actual))
    throw new Error("Publication target changed. Recheck access.");
  return data;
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
  const current = await recheck(
    target,
    number ? view(repo, number) : search(repo, snapshot.terms),
  );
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
    return await readback(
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

async function investigate() {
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
  const issue = await recheck(saved.target, view(repo, parameter));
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
    if (!contains(await view(repo, parameter)))
      throw new Error(
        "Investigation unverified. Inspect GitHub before retrying.",
      );
  }
  return { url: issue.url, investigation: "confirmed" };
}

function prepare(
  path: string,
  source: { target: unknown; snapshot: unknown; number?: string },
  title: string,
  file: string,
) {
  const body = readFileSync(file, "utf8");
  const details = inspectDraft(title, body);
  const operation = source.number ? "--edit" : "--create";
  const review = {
    ...source,
    operation,
    draft: { title, file: resolve(file), digest: reviewId(body) },
  };
  writeFileSync(path, JSON.stringify(review), { flag: "wx" });
  return {
    operation,
    title,
    ...details,
    args: ["--publish", path, reviewId(review)],
  };
}

async function inspect() {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(help);
  if (operation === "--handoff") {
    const handoff = readyHandoff(await view(repo, parameter));
    if ("detail" in handoff) throw new Error(handoff.detail);
    return handoff;
  }
  const number = operation === "--view" ? parameter : undefined;
  if (number?.includes(",") && !save)
    return batches(number.split(","), 4, (n) => view(repo, n));
  const [target, snapshot] = await Promise.all([
    save ? publicationTarget(repo) : null,
    number ? view(repo, number) : search(repo, parameter),
  ]);
  const display = "issues" in snapshot ? searchSummary(snapshot) : snapshot;
  if (!target) return display;
  const dir = mkdtempSync(join(tmpdir(), "scoping-"));
  const path = join(dir, "review.json");
  const source = { target, snapshot, number };
  const result = { dir, target, snapshot: display };
  if (args.length === 6)
    return { ...result, ...prepare(path, source, args[4], args[5]) };
  const record = {
    ...source,
    operation: number ? "--investigate" : "--search",
  };
  writeFileSync(path, JSON.stringify(record));
  const id = reviewId(record);
  return {
    ...result,
    prepare: ["--save", path, id],
    ...(number && { args: ["--investigate", repo, number, path, id] }),
  };
}

function inspectDraft(title: string, body: string) {
  return { ...checkedDraft(title, body), ...requirementsOf(body) };
}

async function run() {
  if (operation === "--package") return packageInfo(repo);
  if (operation === "--check") return check(repo);
  if (operation === "--trace") return trace(args.slice(1));
  if (operation === "--investigate") return investigate();
  if (["--search", "--view", "--handoff"].includes(operation)) return inspect();
  if (operation === "--publish") return publish(args[1], args[2]);
  if (operation === "--save") {
    const [, path, id, title, file] = args;
    const source = readReview(path, id);
    if (source.draft) throw new Error("Already prepared.");
    return prepare(path + ".draft", source, title, file);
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
    return target;
  }
  const [title, file] = args.slice(-2);
  const body = readFileSync(file, "utf8");
  return operation === "--draft"
    ? inspectDraft(title, body)
    : readback(operation, repo, title, body);
}
console.log(JSON.stringify(await run()));
