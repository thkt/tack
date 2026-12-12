/// <reference types="node" />
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupLinked, setupPush } from "./push-fixture.ts";

test("a failed commit reports a hook edit hidden by assume-unchanged", (t) => {
  const f = setupLinked(t, { chosen: "before", hidden: "original" });
  writeFileSync(join(f.cwd, "chosen"), "reviewed");
  const checked = f.tree("chosen");
  assert.equal(checked.status, 0, checked.stdout);
  f.git("update-index", "--assume-unchanged", "hidden");
  writeFileSync(join(f.source, ".git/hooks/pre-commit"), "#!/bin/sh\necho leftover > hidden\necho stopped >&2\nexit 1\n", { mode: 0o755 });
  const body = "Removed unused code. Tests passed.";
  const path = join(f.dir, "body");
  writeFileSync(path, body);
  const digest = createHash("sha256").update(body).digest("hex");
  const result = f.run("publish", f.target, f.base, JSON.parse(checked.stdout).tree, "[Chore] dead 1", path, digest, "chosen");
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "commit");
  assert.match(reply.detail, /stopped/);
  assert.equal(readFileSync(join(f.cwd, "hidden"), "utf8"), "leftover\n");
  assert.match(f.git("sweep-status"), /hidden/);
  assert.match(reply.status, /hidden/);
  assert.match(reply.status, /M  chosen/);
});

test("a failed HEAD inspection retains the index status and hook diagnostic", (t) => {
  const f = setupPush(t);
  writeFileSync(join(f.source, ".git/hooks/pre-commit"), "#!/bin/sh\ntouch leftover\necho stopped >&2\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(f.dir, "git"), `#!/bin/sh
if [ -f leftover ] && [ -n "$GIT_INDEX_FILE" ]; then echo "cannot inspect HEAD" >&2; exit 1; fi
real=$(PATH="\${PATH#*:}" command -v git)
exec "$real" "$@"
`, { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "commit", result.stdout);
  assert.match(reply.detail, /stopped/);
  assert.match(reply.status, /leftover/);
  assert.match(reply.detail, /cannot inspect HEAD/);
});
