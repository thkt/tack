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
    const index = join(git("rev-parse", "--absolute-git-dir"), "index");
    const before = readFileSync(index);
    assert.equal(f.inspect(root).find((row) => row.path === "chosen")?.head, " M");
    assert.deepEqual(readFileSync(index), before);
  });
}
