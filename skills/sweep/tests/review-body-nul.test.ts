/// <reference types="node" />
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("a body containing NUL stops before staging and commit hooks", (t) => {
  const f = setupPush(t);
  const body = "Removed unused code.\0Tests passed.";
  const path = join(f.dir, "body");
  writeFileSync(path, body);
  const checked = f.tree("[id].ts");
  assert.equal(checked.status, 0, checked.stdout);
  const before = f.git("ls-files", "--stage");
  const index = join(f.git("rev-parse", "--absolute-git-dir"), "index");
  const bytes = readFileSync(index);
  writeFileSync(join(f.source, ".git/hooks/pre-commit"), "#!/bin/sh\ntouch hook-ran\n", { mode: 0o755 });
  const digest = createHash("sha256").update(body).digest("hex");
  const result = f.run("publish", f.target, f.base, JSON.parse(checked.stdout).tree, "[Chore] dead 1", path, digest, "[id].ts");
  assert.equal(result.status, 1, result.stdout);
  assert.equal(JSON.parse(result.stdout).stage, "preflight", result.stdout);
  assert.equal(existsSync(join(f.cwd, "hook-ran")), false);
  assert.equal(f.git("ls-files", "--stage"), before);
  assert.deepEqual(readFileSync(index), bytes);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
});
