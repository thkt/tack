/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

for (const mapping of ["direct", "symbolic"]) {
  test("publishing preserves origin/main with a " + mapping + " tracking ref", (t) => {
    const { git, remote, branch, base, publish } = setupPush(t);
    const main = "refs/remotes/origin/main";
    git("update-ref", main, base);
    if (mapping === "direct") git("config", "--replace-all", "remote.origin.fetch", `+refs/heads/${branch}:${main}`);
    else git("symbolic-ref", "refs/remotes/origin/" + branch, main);
    const result = publish();
    assert.equal(remote("rev-parse", "refs/heads/main"), base);
    assert.equal(git("rev-parse", main), base);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(JSON.parse(result.stdout).stage, "push");
    assert.equal(remote("branch", "--list", branch), "");
  });
}
