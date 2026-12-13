/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("the commit preserves a reviewed body's final newline before Git's terminating newline", (t) => {
  const f = setupPush(t);
  const body = "Removed unused code.\nTests passed.\n";
  const subject = "[Chore] dead 1";
  const file = join(f.dir, "body");
  writeFileSync(file, body);
  const checked = f.tree("[id].ts");
  assert.equal(checked.status, 0, checked.stdout);
  const digest = createHash("sha256").update(body).digest("hex");
  const result = f.run("publish", f.target, f.base, JSON.parse(checked.stdout).tree, subject, file, digest, "[id].ts");
  assert.equal(JSON.parse(result.stdout).stage, "pr", result.stdout);
  const raw = execFileSync("git", ["cat-file", "commit", "HEAD"], { cwd: f.cwd });
  const message = raw.subarray(raw.indexOf("\n\n") + 2);
  assert.deepEqual(message, Buffer.from(subject + "\n\n" + body + "\n"));
});
