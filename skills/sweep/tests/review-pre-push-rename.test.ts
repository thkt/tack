/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setupPush } from "./push-fixture.ts";

test("a rejected push reports the branch left by a pre-push rename", (t) => {
  const f = setupPush(t);
  writeFileSync(join(f.source, ".git/hooks/pre-push"), "#!/bin/sh\ngit branch -m renamed-before-push || exit 2\necho push-stopped >&2\nexit 1\n", { mode: 0o755 });
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.stage, "push");
  assert.match(reply.detail, /push-stopped/);
  assert.equal(f.git("branch", "--show-current"), "renamed-before-push");
  assert.equal(f.git("branch", "--list", f.branch), "");
  assert.equal(f.remote("branch", "--list", f.branch), "");
  assert.equal(reply.commit, f.git("rev-parse", "HEAD"));
  assert.equal(reply.branch, "renamed-before-push", result.stdout);
  assert.equal(reply.worktree, f.cwd);
  assert.equal(reply.attemptedBranch, f.branch);
  assert.equal(f.remote("branch", "--list", reply.branch), "");
});

for (const [hook, stage, action] of [
  ["pre-push", "push", "touch lookup-failed; echo push-stopped >&2; exit 1"],
  ["post-commit", "commit", "git branch -m moved && touch lookup-failed; echo commit-stopped >&2"],
]) {
  test(`a failed checkout lookup after ${hook} preserves the diagnostic and commit`, (t) => {
    const f = setupPush(t);
    writeFileSync(join(f.source, ".git/hooks", hook), `#!/bin/sh\n${action}\n`, { mode: 0o755 });
    writeFileSync(join(f.dir, "git"), `#!/bin/sh
case " $* " in
  *" branch --show-current "*) if test -f lookup-failed; then echo "cannot read branch" >&2; exit 1; fi ;;
esac
real=$(PATH="\${PATH#*:}" command -v git)
exec "$real" "$@"
`, { mode: 0o755 });
    const result = f.publish();
    const reply = JSON.parse(result.stdout);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(reply.stage, stage);
    assert.ok(reply.detail.includes(stage + "-stopped"), reply.detail);
    assert.match(reply.detail, /cannot read branch/);
    assert.equal(reply.commit, f.git("rev-parse", "HEAD"));
    assert.equal(reply.attemptedBranch, stage === "push" ? f.branch : undefined);
    assert.equal(reply.branch, undefined);
    assert.equal(f.remote("branch", "--list", f.branch), "");
  });
}
