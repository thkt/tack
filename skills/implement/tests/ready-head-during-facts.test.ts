import assert from "node:assert/strict";
import test from "node:test";
import { assertStopped, builtBodyAt, fakePublishGh, ghCallsOf, headOf, onOrigin, publishedOnce, run, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";

useLaunchFixture();

test("ready checks the HEAD returned by publishFactsOf after the repository lookup", () => {
  const f = publishedOnce();
  const commit = headOf(f);
  fakePublishGh(f, { during: { call: "repo", index: 1, shell: "git commit -q --allow-empty -m stacked" } });
  onOrigin(f, commit, { number: 9, body: String(builtBodyAt(f, commit)) });
  const result = run(f, { action: "ready", worktree: worktreeOf(f) });
  assert.notEqual(headOf(f), commit);
  assertStopped(result, "not-published", "ask");
  assert.deepEqual(ghCallsOf(f, "ready"), []);
});
