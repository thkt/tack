/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("publishing preserves an existing local tag targeted by the fetch refspec", (t) => {
  const { git, remote, branch, base, publish } = setupPush(t);
  git("tag", "release", base);
  git("config", "--replace-all", "remote.origin.fetch", `+refs/heads/${branch}:refs/tags/release`);
  const result = publish();
  assert.equal(git("rev-parse", "refs/tags/release"), base);
  assert.equal(result.status, 1, result.stdout);
  assert.equal(JSON.parse(result.stdout).stage, "push");
  assert.equal(remote("branch", "--list", branch), "");
});
