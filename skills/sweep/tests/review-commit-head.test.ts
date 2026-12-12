/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

for (const hook of ["pre-commit", "post-commit"]) {
  test("a " + hook + " hook changing symbolic HEAD cannot redirect the commit to main", (t) => {
    const { git, remote, source, branch, base, publish } = setupPush(t);
    writeFileSync(join(source, ".git/hooks", hook), "#!/bin/sh\necho checkout-diagnostic >&2\ngit symbolic-ref HEAD refs/heads/main\n", { mode: 0o755 });
    const result = publish();
    assert.equal(git("rev-parse", "refs/heads/main"), base, result.stdout);
    assert.equal(remote("branch", "--list", branch), "", result.stdout);
    assert.equal(result.status, 1);
    const reply = JSON.parse(result.stdout);
    assert.equal(reply.stage, "commit");
    if (hook === "post-commit") {
      assert.match(reply.detail, /checkout-diagnostic/);
      assert.equal(reply.commit, git("rev-parse", "refs/heads/" + branch));
      assert.match(reply.detail, /Commit branch changed/);
    }
  });
}
