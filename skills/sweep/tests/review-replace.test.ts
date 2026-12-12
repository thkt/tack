/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupLinked } from "./push-fixture.ts";

test("tree does not inherit unrelated files from a local replacement for BASE", (t) => {
  const { cwd, source, git, base, tree } = setupLinked(t, { target: "before" });
  writeFileSync(join(source, "private"), "LOCAL-ONLY");
  git("-C", source, "add", "private");
  const replacement = git("commit-tree", git("-C", source, "write-tree"), "-m", "local");
  git("replace", base, replacement);
  writeFileSync(join(cwd, "target"), "after");
  const result = tree("target");
  const reply = JSON.parse(result.stdout);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(git("--no-replace-objects", "ls-tree", "-r", "--name-only", reply.tree), "target");
});
