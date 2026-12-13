/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("preparation detects a tracked edit hidden in a submodule index before editing", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const source = (...args: string[]) => f.git("-C", f.source, ...args);
  source("-c", "protocol.file.allow=always", "submodule", "add", join(f.dir, "origin.git"), "nested");
  source("commit", "-m", "add submodule");
  source("push", "origin", "HEAD:refs/heads/main");
  f.git("merge", "--ff-only", source("rev-parse", "HEAD"));
  const base = f.git("rev-parse", "HEAD");
  f.git("-c", "protocol.file.allow=always", "submodule", "update", "--init");
  const nested = join(f.cwd, "nested");
  f.git("-C", nested, "update-index", "--assume-unchanged", "chosen");
  writeFileSync(join(nested, "chosen"), "unintended");
  assert.equal(f.git("rev-parse", "HEAD"), base);
  assert.equal(f.git("-C", nested, "show", "HEAD:chosen"), "before");
  assert.equal(f.git("-C", nested, "status", "--porcelain"), "");
  assert.equal(f.inspect(f.cwd).find((row) => row.path === "nested")?.head, " M");
});
