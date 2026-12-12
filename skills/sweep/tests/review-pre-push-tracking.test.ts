/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("a tracking ref created by pre-push is not overwritten by the publisher", (t) => {
  const { git, source, branch, base, publish } = setupPush(t);
  const tracking = "refs/remotes/origin/" + branch;
  writeFileSync(join(source, ".git/hooks/pre-push"), `#!/bin/sh\ngit update-ref ${tracking} ${base}\n`, { mode: 0o755 });
  const result = publish();
  const value = git("for-each-ref", "--format=%(objectname)", tracking);
  assert.equal(value, base, result.stdout);
  assert.equal(JSON.parse(result.stdout).stage, "pr");
});

test("a tracking ref redirected during pre-push cannot overwrite main", (t) => {
  const { git, source, branch, base, publish } = setupPush(t);
  const tracking = "refs/remotes/origin/" + branch;
  writeFileSync(join(source, ".git/hooks/pre-push"), `#!/bin/sh\ngit symbolic-ref ${tracking} refs/heads/main\n`, { mode: 0o755 });
  const result = publish();
  assert.equal(git("rev-parse", "refs/heads/main"), base, result.stdout);
  assert.equal(git("symbolic-ref", tracking), "refs/heads/main");
  assert.equal(JSON.parse(result.stdout).stage, "pr");
});
