/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("tree and publish reject an unlisted staged path whose bytes decode to the selected name", (t) => {
  const selected = "file\ufffd";
  const f = setupLinked(t, { [selected]: "before" });
  writeFileSync(join(f.cwd, selected), "reviewed");
  const checked = f.tree(selected);
  assert.equal(checked.status, 0, checked.stdout);
  const blob = f.git("rev-parse", "HEAD:" + selected);
  const other = Buffer.concat([Buffer.from("file"), Buffer.from([255])]);
  const input = Buffer.concat([Buffer.from(`100644 ${blob}\t`), other, Buffer.from([0])]);
  execFileSync("git", ["update-index", "-z", "--index-info"], { cwd: f.cwd, input });
  const staged = () => execFileSync("git", ["diff", "--cached", "--name-only", "-z"], { cwd: f.cwd });
  const expected = Buffer.concat([other, Buffer.from([0])]);
  assert.deepEqual(staged(), expected);
  const result = f.tree(selected);
  const body = "Removed unused code. Tests passed.";
  const path = join(f.dir, "body");
  writeFileSync(path, body);
  const digest = createHash("sha256").update(body).digest("hex");
  const published = f.run("publish", f.target, f.base, JSON.parse(checked.stdout).tree, "[Chore] dead 1", path, digest, selected);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(JSON.parse(result.stdout).ok, false);
  assert.equal(published.status, 1, published.stdout);
  assert.equal(JSON.parse(published.stdout).stage, "preflight", published.stdout);
  assert.deepEqual(staged(), expected);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
});
