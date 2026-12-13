#!/usr/bin/env bun
/// <reference types="node" />

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { issueDraftOf } from "../../_lib/issue.ts";

const args = process.argv.slice(2);
const local = args[0] === "--draft";
const [title, bodyFile] = args.slice(-2);
if (args.length !== (local ? 3 : 4) || !title || !bodyFile) {
  throw new Error("Usage: verify-issue.ts (--draft | OWNER/REPO ISSUE_URL) TITLE BODY_FILE");
}

if (local) {
  const draft = issueDraftOf(title, readFileSync(bodyFile, "utf8"));
  if ("reason" in draft) {
    console.error(draft.detail);
    process.exit(1);
  }
  process.exit(0);
}

const [repository, url] = args;

const target = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/[1-9]\d*$/.exec(url);
if (!target || target[1].toLowerCase() !== repository.toLowerCase()) {
  throw new Error(`Expected a github.com Issue URL for ${repository}.`);
}

const body = readFileSync(bodyFile, "utf8");
const reply = execFileSync("gh", ["issue", "view", url, "--json", "url,title,body,state"], { encoding: "utf8" });
const issue = JSON.parse(reply);
if (typeof issue?.url !== "string" || issue.url.toLowerCase() !== url.toLowerCase()) {
  throw new Error(`GitHub returned a different Issue URL than ${url}.`);
}
if (issue.title !== title) throw new Error(`Title mismatch for ${url}.`);
if (issue.body !== body) throw new Error(`Body mismatch for ${url}.`);
if (issue.state !== "OPEN" && issue.state !== "CLOSED") throw new Error(`Unknown Issue state for ${url}.`);
console.log(JSON.stringify({ url: issue.url, state: issue.state }));
