/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("a post-commit branch mismatch reports the hook output", (t) => {
  const f = setupPush(t);
  writeFileSync(join(f.source, ".git/hooks/post-commit"), "#!/bin/sh\necho hook-diagnostic >&2\ngit symbolic-ref HEAD refs/heads/main\n", { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "commit");
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.match(reply.detail, /hook-diagnostic/);
});
