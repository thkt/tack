import assert from "node:assert/strict";
import test from "node:test";
import {
  ISSUE,
  assertStopped,
  builtBodyAt,
  fakePublishGh,
  ghCallsOf,
  headOf,
  onOrigin,
  publishedOnce,
  run,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("ready rejects an issue with the same number in another repository using the gh JSON shape", () => {
  const f = publishedOnce();
  const commit = headOf(f);
  const refs = [
    {
      id: "I_other",
      number: ISSUE,
      url: `https://github.com/other/repo/issues/${ISSUE}`,
      repository: {
        id: "R_other",
        name: "repo",
        owner: { id: "U_other", login: "other" },
      },
    },
  ];
  fakePublishGh(f, {
    view: { stdout: JSON.stringify({ closingIssuesReferences: refs }) },
  });
  onOrigin(f, commit, { number: 9, body: String(builtBodyAt(f, commit)) });
  assertStopped(
    run(f, { action: "ready", worktree: worktreeOf(f) }),
    "closes-mismatch",
  );
  assert.deepEqual(ghCallsOf(f, "ready"), []);
});
