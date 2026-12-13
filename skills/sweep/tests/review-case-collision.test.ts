/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked, setupPush } from "./push-fixture.ts";

function caseVariant(root: string, name = "tracked") {
  const other = join(root, name.toUpperCase());
  if (existsSync(other)) renameSync(join(root, name), other);
  else writeFileSync(other, "unreviewed");
}

test("tree rejects an untracked case variant even when Git ignores case", (t) => {
  const f = setupLinked(t, { chosen: "before", tracked: "original" });
  f.git("config", "core.ignoreCase", "true");
  writeFileSync(join(f.cwd, "chosen"), "reviewed");
  caseVariant(f.cwd);
  assert.match(f.git("-c", "core.ignoreCase=false", "status", "--porcelain", "-uall"), /\?\? TRACKED/);
  const result = f.tree("chosen");
  assert.equal(result.status, 1, result.stdout);
  assert.match(JSON.parse(result.stdout).detail, /TRACKED/);
});

test("publish stops before commit when a case variant appears after inspection", (t) => {
  const f = setupPush(t);
  f.git("config", "core.ignoreCase", "true");
  caseVariant(f.cwd, "[id].ts");
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "preflight");
  assert.match(reply.detail, /\[ID\]\.TS/);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
});

test("original and post-preparation inspections include case variants", (t) => {
  const f = setupLinked(t, { tracked: "original" });
  f.git("config", "core.ignoreCase", "true");
  for (const root of [f.source, f.cwd]) {
    caseVariant(root);
    const variant = f.inspect(root).find((row) => row.path === "TRACKED");
    assert.deepEqual(variant, { path: "TRACKED", index: "??", head: "??" });
  }
});
