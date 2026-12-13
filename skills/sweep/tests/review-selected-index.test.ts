/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("publish preserves another staged version of a reviewed path", (t) => {
  const f = setupPush(t);
  const path = join(f.cwd, "[id].ts");
  writeFileSync(path, "another staged edit");
  f.git("--literal-pathspecs", "add", "--", "[id].ts");
  const staged = f.git("rev-parse", ":[id].ts");
  writeFileSync(path, "after");
  writeFileSync(join(f.source, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  assert.equal(f.git("rev-parse", ":[id].ts"), staged);
  assert.equal(f.git("rev-parse", "HEAD"), f.base);
  assert.equal(f.remote("branch", "--list", f.branch), "");
});

for (const change of ["mode", "deletion"]) {
  test("publish preserves a conflicting staged " + change + " of a reviewed file", (t) => {
    const f = setupPush(t);
    if (change === "mode") f.git("--literal-pathspecs", "add", "--chmod=+x", "--", "[id].ts");
    else f.git("--literal-pathspecs", "rm", "--cached", "--", "[id].ts");
    const before = f.git("ls-files", "--stage");
    const result = f.publish();
    assert.equal(result.status, 1, result.stdout);
    assert.equal(f.git("ls-files", "--stage"), before);
    assert.equal(f.git("rev-parse", "HEAD"), f.base);
    assert.equal(f.remote("branch", "--list", f.branch), "");
  });
}
