/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked } from "./push-fixture.ts";

test("start rejects a checkout renamed with trailing Unicode whitespace", (t) => {
  const f = setupLinked(t, { chosen: "before" });
  const requested = "refactor/sweep-state";
  const renamed = requested + "\u3000";
  writeFileSync(join(f.source, ".git/hooks/post-checkout"), `#!/bin/sh\ngit branch -m '${renamed}'\n`, { mode: 0o755 });
  const result = f.run("start", requested);
  const reply = JSON.parse(result.stdout);
  const actual = execFileSync("git", ["-C", reply.worktree, "symbolic-ref", "HEAD"], { encoding: "utf8" });
  assert.equal(actual, "refs/heads/" + renamed + "\n");
  assert.equal(result.status, 1, result.stdout);
  assert.equal(reply.stage, "worktree");
  assert.equal(reply.branch, renamed);
});
