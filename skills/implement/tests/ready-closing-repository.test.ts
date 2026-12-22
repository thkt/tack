import assert from "node:assert/strict";
import test from "node:test";
import { fakePublishGh, ghCallsOf, onOrigin } from "./_publish-fixture.ts";
import {
  ISSUE,
  builtBodyAt,
  headOf,
  publishedOnce,
  run,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("ready does not switch for a closing issue in another repository identified by its URL", () => {
  const f = publishedOnce();
  const commit = headOf(f);
  fakePublishGh(f, {
    view: {
      stdout: JSON.stringify({
        closingIssuesReferences: [
          {
            number: ISSUE,
            url: `https://github.com/other/repo/issues/${ISSUE}`,
          },
        ],
      }),
    },
  });
  onOrigin(f, commit, { number: 9, body: String(builtBodyAt(f, commit)) });
  const result = run(f, { action: "ready", worktree: worktreeOf(f) });
  assert.deepEqual(ghCallsOf(f, "ready"), []);
  assert.equal(result.status, 1);
});
