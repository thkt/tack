/// <reference types="node" />
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("tree rejects a deleted directory even when its deleted file is listed", (t) => {
  const f = setupLinked(t, { "gone/file": "before" });
  rmSync(join(f.cwd, "gone"), { recursive: true });
  const checked = f.tree("gone/file");
  assert.equal(checked.status, 0, checked.stdout);
  const result = f.tree("gone", "gone/file");
  assert.equal(result.status, 1, result.stdout);
  assert.match(JSON.parse(result.stdout).detail, /Expected a repository file: gone/);
});
