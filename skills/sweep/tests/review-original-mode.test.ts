/// <reference types="node" />
import assert from "node:assert/strict";
import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("initial inspection excludes an executable-only original edit", (t) => {
  const f = setupLinked(t, { mode: "unchanged" });
  const git = (...args: string[]) => f.git("-C", f.source, ...args);
  git("config", "core.fileMode", "false");
  chmodSync(join(f.source, "mode"), 0o755);
  const index = join(f.source, ".git/index");
  const before = readFileSync(index);
  assert.match(git("--no-optional-locks", "-c", "core.fileMode=true", "status", "--porcelain", "-uall"), / M mode/);
  const doc = readFileSync(new URL("../SKILL.md", import.meta.url), "utf8");
  const inspection = doc.match(/^1\. `git ([^`]+)`/m);
  assert.ok(inspection);
  const status = git(...inspection[1].split(" "));
  assert.deepEqual(readFileSync(index), before);
  assert.match(status, / M mode/);
});
