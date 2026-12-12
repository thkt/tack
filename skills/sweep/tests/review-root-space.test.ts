/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupLinked } from "./push-fixture.ts";

test("start resolves a repository ending in a space and tree resolves the dedicated file", (t) => {
  const { source, cwd, git, tree } = setupLinked(t, { chosen: "before" });
  assert.ok(source.endsWith(" "));
  writeFileSync(join(cwd, "chosen"), "reviewed");
  const result = tree("chosen");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git("show", JSON.parse(result.stdout).tree + ":chosen"), "reviewed");
});
