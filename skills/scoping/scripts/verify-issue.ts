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

const [repository, url] = args;
if (!local) {
  const target = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/[1-9]\d*$/.exec(url);
  if (target?.[1].toLowerCase() !== repository.toLowerCase()) throw new Error(`Expected a github.com Issue URL for ${repository}.`);
}

const body = readFileSync(bodyFile, "utf8");
if (local) {
  const lines = body.trim().split(/\r\n?|\n/);
  const fence = /^(`{3,}|~{3,})/.exec(lines[0])?.[1];
  if (fence) {
    const close = new RegExp("^ {0,3}" + fence[0] + "{" + fence.length + ",}\\s*$");
    if (lines.findIndex((line, i) => i > 0 && close.test(line)) === lines.length - 1) {
      throw new Error("Remove the outer fence from the Issue body.");
    }
  }
  const draft = issueDraftOf(title, body);
  if (!("reason" in draft)) process.exit(0);
  console.error(draft.detail);
  process.exit(1);
}

const reply = execFileSync("gh", ["issue", "view", url, "--json", "url,title,body,state"], { encoding: "utf8" });
const issue = JSON.parse(reply);
if (typeof issue?.url !== "string" || issue.url.toLowerCase() !== url.toLowerCase()) {
  throw new Error(`GitHub returned a different Issue URL than ${url}.`);
}
if (issue.title !== title) throw new Error(`Title mismatch for ${url}.`);
if (issue.body !== body) throw new Error(`Body mismatch for ${url}.`);
if (issue.state !== "OPEN" && issue.state !== "CLOSED") throw new Error(`Unknown Issue state for ${url}.`);
console.log(JSON.stringify({ url: issue.url, state: issue.state }));
