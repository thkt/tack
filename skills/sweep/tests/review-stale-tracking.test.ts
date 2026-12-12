/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("publishing preserves an existing tracking ref left after remote deletion", (t) => {
  const { git, remote, branch, base, publish } = setupPush(t, true);
  const tracking = "refs/remotes/origin/" + branch;
  assert.equal(git("rev-parse", tracking), base);
  assert.equal(remote("branch", "--list", branch), "");
  assert.equal(git("branch", "--list", branch), "");
  const result = publish();
  assert.equal(git("rev-parse", tracking), base, result.stdout);
  assert.equal(remote("rev-parse", "refs/heads/" + branch + "-2"), git("rev-parse", "HEAD"));
});

test("a tracking ref created during commit stops the push", (t) => {
  const { git, remote, source, branch, base, publish } = setupPush(t);
  const tracking = "refs/remotes/origin/" + branch;
  writeFileSync(join(source, ".git/hooks/post-commit"), `#!/bin/sh\ngit update-ref ${tracking} HEAD^\n`, { mode: 0o755 });
  const result = publish();
  assert.equal(git("rev-parse", tracking), base, result.stdout);
  assert.equal(remote("branch", "--list", branch), "");
  assert.equal(JSON.parse(result.stdout).stage, "push");
});
