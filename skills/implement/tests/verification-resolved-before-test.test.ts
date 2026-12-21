import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  run,
  assertSucceeded,
  assertStopped,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";
import { preparedAt } from "../scripts/launch-state.ts";
import { resolved } from "./_verification.ts";
import { verify } from "../scripts/verification.ts";
useLaunchFixture();
test("a resolved pre-test doubt permits writing the first test", async () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { verify: [{ exit: 1 }] });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertStopped(
    run(f, (plan.next as { args: string[] }).args),
    "verification-failed",
  );
  const p = preparedAt(worktreeOf(f))!;
  let n = 0;
  const result = await verify(p, ISSUE_REPLY.body, async (dir) => {
    n++;
    if (n === 4) return resolved("4", "subshell", "blocked").reply;
    if (n === 3)
      writeFileSync(
        join(dir, "first.test.ts"),
        `import {test,expect} from 'bun:test';test('subshell',()=>expect('$(publish)'.includes('publish')).toBe(true));`,
      );
    const data =
      n === 1
        ? { conflict: "Does the rule include subshells?" }
        : n === 3
          ? { expected: "subshell publication is blocked", findings: [] }
          : { reason: "the body explicitly includes subshells", findings: [] };
    return { session_id: String(n), result: JSON.stringify(data) };
  });
  assert.equal(result, null);
});
