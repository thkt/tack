/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("a failed hook reports untracked files even when status hides them", (t) => {
  const f = setupPush(t);
  f.git("config", "status.showUntrackedFiles", "no");
  writeFileSync(join(f.source, ".git/hooks/pre-commit"), "#!/bin/sh\necho leftover > hook-output\necho stopped >&2\nexit 1\n", { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "commit", result.stdout);
  assert.equal(readFileSync(join(f.cwd, "hook-output"), "utf8"), "leftover\n");
  assert.match(f.git("status", "--short", "-uall"), /\?\? hook-output/);
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.match(reply.status, /hook-output/);
});

test("a failed status lookup preserves the original hook diagnostic and reports the lookup failure", (t) => {
  const f = setupPush(t);
  writeFileSync(join(f.source, ".git/hooks/pre-commit"), "#!/bin/sh\necho stopped >&2\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(f.dir, "git"), `#!/bin/sh
case " $* " in
  *" status "*" --branch "*) echo "cannot inspect checkout" >&2; exit 1 ;;
esac
real=$(PATH="\${PATH#*:}" command -v git)
exec "$real" "$@"
`, { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "commit", result.stdout);
  assert.match(reply.detail, /stopped/);
  assert.match(reply.detail, /cannot inspect checkout/);
});
