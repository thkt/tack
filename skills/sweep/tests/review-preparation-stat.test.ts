/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

for (const location of ["preparation", "original"]) {
  test(location + " detects a same-size candidate edit with a preserved timestamp", (t) => {
    const f = setupLinked(t, { chosen: "before" });
    const root = location === "preparation" ? f.cwd : f.source;
    const git = (...args: string[]) => f.git("-C", root, ...args);
    git("config", "core.trustctime", "false");
    git("config", "core.checkStat", "minimal");
    const path = join(root, "chosen");
    const old = new Date("2001-01-01T00:00:00Z");
    utimesSync(path, old, old);
    git("update-index", "--refresh");
    writeFileSync(path, "edited");
    utimesSync(path, old, old);
    assert.equal(readFileSync(path, "utf8"), "edited");
    assert.equal(git("show", "HEAD:chosen"), "before");
    assert.equal(git("--no-optional-locks", "status", "--porcelain", "-uall"), "");
    const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
    const inspection = location === "preparation" ? doc.match(/依存関係を用意する。.*?(?=対象 repo の `check:feedback`)/s)?.[0] : doc.match(/^1\. .*/m)?.[0];
    assert.ok(inspection);
    const status = location === "preparation" ? inspection.match(/`git ([^`]*status[^`]*)`/) : inspection.match(/`git (sweep-status)`/);
    const flags = inspection.match(/`git ([^`]*ls-files[^`]*)`/);
    assert.ok(status && flags);
    const index = join(git("rev-parse", "--absolute-git-dir"), "index");
    const before = readFileSync(index);
    const changes = git(...status[1].split(" "));
    const entries = git(...flags[1].split(" "));
    assert.ok(changes.includes("chosen") || /^[a-zS] chosen\0/.test(entries), JSON.stringify({ changes, entries }));
    assert.deepEqual(readFileSync(index), before);
  });
}
