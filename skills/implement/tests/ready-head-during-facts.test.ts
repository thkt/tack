import assert from "node:assert/strict";
import test from "node:test";
import { fakePublishGh, ghCallsOf, onOrigin } from "./_publish-fixture.ts";
import {
  assertStopped,
  builtBodyAt,
  headOf,
  publishedOnce,
  run,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

for (const [call, index] of [
  ["repo", 1],
  ["checks", 1],
  ["pulls", 2],
] as const) {
  test(`ready checks local HEAD after ${call} lookup ${index} before switching`, () => {
    const f = publishedOnce();
    const commit = headOf(f);
    fakePublishGh(f, {
      during: { call, index, shell: "git commit -q --allow-empty -m stacked" },
    });
    onOrigin(f, commit, { number: 9, body: String(builtBodyAt(f, commit)) });
    const result = run(f, { action: "ready", worktree: worktreeOf(f) });
    assert.notEqual(headOf(f), commit);
    assertStopped(result, "not-published", "ask");
    assert.deepEqual(ghCallsOf(f, "ready"), []);
  });
}
