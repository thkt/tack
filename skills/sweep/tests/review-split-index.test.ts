/// <reference types="node" />
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

for (const [setting, value] of [["splitIndex.maxPercentChange", "0"], ["splitIndex.sharedIndexExpire", "never"]]) {
  test(`tree leaves no shared index files with ${setting}=${value}`, (t) => {
    const f = setupLinked(t, { chosen: "before" });
    f.git("config", "core.splitIndex", "true");
    f.git("config", setting, value);
    const dir = f.git("rev-parse", "--absolute-git-dir");
    const shared = () => readdirSync(dir).filter((name) => name.startsWith("sharedindex.")).sort();
    const before = shared();
    writeFileSync(join(f.cwd, "chosen"), "reviewed");
    const result = f.tree("chosen");
    assert.equal(result.status, 0, result.stdout);
    assert.deepEqual(shared(), before);
    assert.equal(f.git("config", "core.splitIndex"), "true");
  });
}
