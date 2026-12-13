/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("tree rejects an unlisted staged path whose invalid UTF-8 decodes to a listed path", (t) => {
  const chosen = "name\uFFFD";
  const f = setupLinked(t, { [chosen]: "before" });
  writeFileSync(join(f.cwd, chosen), "after");
  const blob = f.git("rev-parse", "HEAD:" + chosen);
  const entry = Buffer.concat([Buffer.from("100644 " + blob + "\tname"), Buffer.from([255, 0])]);
  execFileSync("git", ["-c", "core.precomposeUnicode=false", "update-index", "-z", "--index-info"], { cwd: f.cwd, input: entry });
  const staged = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], { cwd: f.cwd });
  assert.ok(staged.includes(255));
  const result = f.tree(chosen);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(JSON.parse(result.stdout).ok, false);
});
