/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

for (const flag of ["assume-unchanged", "skip-worktree"]) {
  test("the post-preparation inspection detects a candidate hidden by " + flag, (t) => {
    const f = setupLinked(t, { chosen: "before" });
    f.git("update-index", "--" + flag, "chosen");
    writeFileSync(join(f.cwd, "chosen"), "unintended");
    const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
    const preparation = doc.match(/依存関係を用意する。.*?(?=対象 repo の `check:feedback`)/s)?.[0];
    assert.ok(preparation);
    const status = preparation.match(/`git ([^`]* status [^`]*)`/);
    assert.ok(status);
    assert.equal(f.git(...status[1].split(" ")), "");
    assert.equal(f.git("sweep-status"), " M chosen");
    const flags = preparation.match(/`git ([^`]*ls-files[^`]*)`/);
    assert.ok(flags);
    assert.equal(f.git(...flags[1].split(" ")), (flag === "assume-unchanged" ? "h" : "S") + " chosen\0");
  });

  test("tree rejects an unlisted tracked edit hidden by " + flag, (t) => {
    const f = setupLinked(t, { chosen: "before", unrelated: "original" });
    writeFileSync(join(f.cwd, "chosen"), "reviewed");
    f.git("update-index", "--" + flag, "unrelated");
    writeFileSync(join(f.cwd, "unrelated"), "unreviewed");
    assert.equal(f.git("status", "--porcelain", "-uall"), " M chosen");
    const index = join(f.git("rev-parse", "--absolute-git-dir"), "index");
    const before = readFileSync(index);
    const result = f.tree("chosen");
    assert.equal(result.status, 1, result.stdout);
    assert.equal(JSON.parse(result.stdout).ok, false);
    assert.deepEqual(readFileSync(index), before);
  });
}
