/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("a branch named after the reviewed commit cannot redirect the push source", (t) => {
  const { git, remote, source, branch, base, publish } = setupPush(t);
  writeFileSync(join(source, ".git/hooks/post-commit"), `#!/bin/sh
git update-ref "refs/heads/$(git rev-parse HEAD)" HEAD^
`, { mode: 0o755 });
  const result = publish();
  const reviewed = git("rev-parse", "HEAD");
  assert.equal(git("rev-parse", "refs/heads/" + reviewed), base);
  assert.equal(remote("rev-parse", "refs/heads/" + branch), reviewed, result.stdout);
});
