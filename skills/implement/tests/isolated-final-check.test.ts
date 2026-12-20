import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { treeHash } from "../../_lib/gate_record.ts";
import { checkTurn, passedCheckFor } from "../scripts/check.ts";
import { checkedPackage, commitToBase, fixture, git, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";

useLaunchFixture();

for (const dependency of ["declared", "checkout-only", "home-only"]) {
  test(`final acceptance isolates ${dependency} dependencies`, async () => {
    const f = fixture();
    const declared = dependency === "declared";
    const name = declared ? "control" : "hidden-only";
    commitToBase(f, {
      ...checkedPackage(`bun -e 'require("${name}")'`),
      "control/index.js": "module.exports = 1;",
      ".gitignore": "node_modules/\n",
    });
    const cwd = dependency === "checkout-only" ? join(f.repo, ".claude/worktrees/implement-42") : worktreeOf(f);
    git(f.repo, "worktree", "add", "--detach", cwd, "HEAD");
    const install = spawnSync(process.execPath, ["install", "--frozen-lockfile", "--ignore-scripts"], { cwd, encoding: "utf8" });
    assert.equal(install.status, 0, install.stderr);
    if (!declared) {
      const modules = join(dependency === "checkout-only" ? f.repo : f.root, "node_modules", name);
      mkdirSync(modules, { recursive: true });
      writeFileSync(join(modules, "index.js"), "module.exports = 42;");
    }
    writeFileSync(join(cwd, "change.txt"), "uncommitted");
    const tree = treeHash(cwd);
    const record = await checkTurn(cwd, cwd, {});
    assert.ok(record);
    assert.equal((record.development as Record<string, unknown>).outcome, "passed");
    assert.equal(record.stage, "isolated");
    if (!declared) assert.match(record.log_tail, /hidden-only/);
    assert.equal(record.outcome, declared ? "passed" : "failed", record.log_tail);
    assert.equal(passedCheckFor(record, tree), declared);
    assert.equal(git(cwd, "rev-parse", "HEAD"), git(f.repo, "rev-parse", "HEAD"));
  });
}
