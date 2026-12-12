/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("staging a reviewed file preserves an unlisted staged descendant", (t) => {
  const { git, source, publish } = setupPush(t);
  const blob = git("rev-parse", "HEAD:[id].ts");
  git("--literal-pathspecs", "rm", "-f", "--cached", "--", "[id].ts");
  git("update-index", "--add", "--cacheinfo", "100644," + blob + ",[id].ts/private");
  writeFileSync(join(source, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const result = publish();
  assert.equal(result.status, 1, result.stdout);
  assert.ok(git("ls-files").split("\n").includes("[id].ts/private"), result.stdout);
  assert.equal(git("rev-parse", ":[id].ts/private"), blob);
});
