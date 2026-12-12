/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

const fakeGh = `#!/usr/bin/env bun
const { execFileSync } = require("node:child_process");
const { readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
const repository = "team/project";
const repo = { full_name: repository };
const store = process.env.BARE + ".pr";
if (args[0] === "repo") console.log(JSON.stringify({ nameWithOwner: repository, id: "R1", defaultBranchRef: { name: "main" }, url: "https://github.com/team/project" }));
else if (args.includes("GET")) console.log("[]");
else if (args.includes("POST")) {
  const data = JSON.parse(readFileSync(0, "utf8"));
  const sha = execFileSync("git", ["--git-dir", process.env.BARE, "rev-parse", "refs/heads/" + data.head], { encoding: "utf8" }).trim();
  const pr = { ...data, number: 1, html_url: "https://github.com/team/project/pull/1", state: "open", base: { repo, ref: data.base }, head: { repo, ref: data.head, sha } };
  writeFileSync(store, JSON.stringify(pr));
  console.log(JSON.stringify(pr));
} else console.log(readFileSync(store, "utf8"));
`;

for (const renamed of ["renamed-during-push", "renamed-before-success"]) {
  test("successful publication reports the checkout renamed to " + renamed, (t) => {
    const f = setupPush(t);
    writeFileSync(join(f.source, ".git/hooks/pre-push"), `#!/bin/sh\ngit branch -m ${renamed}\n`, { mode: 0o755 });
    writeFileSync(join(f.dir, "gh"), fakeGh, { mode: 0o755 });
    const result = f.publish();
    assert.equal(result.status, 0, result.stdout);
    const reply = JSON.parse(result.stdout);
    const actual = f.git("branch", "--show-current");
    assert.equal(actual, renamed);
    assert.equal(f.git("branch", "--list", f.branch), "");
    assert.equal(f.remote("rev-parse", "refs/heads/" + f.branch), f.git("rev-parse", "HEAD"));
    assert.equal(f.remote("rev-parse", "refs/heads/" + f.branch), reply.commit);
    assert.equal(reply.worktree, f.cwd);
    assert.equal(reply.localBranch ?? reply.branch, actual, result.stdout);
    assert.equal(reply.remoteBranch, f.branch);
    const pr = JSON.parse(readFileSync(join(f.dir, "origin.git.pr"), "utf8"));
    assert.equal(pr.head.ref, f.branch);
    assert.equal(pr.head.sha, reply.commit);
    assert.equal(pr.draft, true);
    assert.equal(reply.url, pr.html_url);
  });
}
