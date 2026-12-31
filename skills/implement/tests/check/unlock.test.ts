import assert from "node:assert/strict";
import test from "node:test";
import {
  assertStopped,
  IMPLEMENTED,
  launchRecord,
  run,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import { setup, stubBun } from "../verification/fixtures/setup.ts";
useLaunchFixture();

for (const remove of [true, false])
  test(
    "a correction cannot clear a failed check by " +
      (remove ? "removing its script" : "leaving the tree unchanged"),
    () => {
      const { f, start, resume, worktree } = setup(
        {
          continue: [
            {
              reply: IMPLEMENTED.reply,
              ...(remove && { files: { "package.json": "{}" } }),
            },
          ],
        },
        true,
      );
      stubBun(
        f,
        'if [ "$1" = run ] && [ "$2" = check:feedback ]; then exit 3; fi',
      );
      const failed = assertStopped(start(), "check-failed");
      const tree = (launchRecord(worktree).checks as { tree: string }[])[0]
        .tree;
      const first = assertStopped(
        run(
          f,
          (failed.next as { args: string[] }).args,
          {},
          JSON.stringify({ tree, reason: "reproduce the introduced failure" }),
        ),
        "check-failed",
      );
      assert.equal(first.detail, failed.detail);
      const again = assertStopped(resume(), "check-failed");
      assert.equal(again.detail, failed.detail);
      assert.deepEqual(again.steps, []);
    },
  );
