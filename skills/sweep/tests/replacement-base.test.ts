/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupLinked } from "./push-fixture.ts";

test("tree never inherits an unlisted change from a local replacement of BASE", (t) => {
  const { cwd, source, git, base, tree } = setupLinked(t, { chosen: "before", unrelated: "original" });
  writeFileSync(join(source, "unrelated"), "LOCAL-ONLY");
  git("-C", source, "add", "unrelated");
  const replacement = git("commit-tree", git("-C", source, "write-tree"), "-m", "replacement");
  git("replace", base, replacement);
  writeFileSync(join(cwd, "chosen"), "after");
  const result = tree("chosen");
  const value = JSON.parse(result.stdout);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(git("--no-replace-objects", "show", value.tree + ":unrelated"), "original");
});
