/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("a distinct remote ref with a matching suffix does not invalidate a confirmed push", (t) => {
  const f = setupPush(t);
  const other = "archive/refs/heads/" + f.branch;
  f.remote("branch", other, f.base);
  const result = f.publish();
  const reply = JSON.parse(result.stdout);
  assert.equal(f.remote("rev-parse", "refs/heads/" + f.branch), f.git("rev-parse", "HEAD"));
  assert.equal(f.remote("rev-parse", "refs/heads/" + other), f.base);
  assert.equal(reply.stage, "pr", result.stdout);
});
