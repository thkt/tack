import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  assertSucceeded,
  run,
  worktreeOf,
  launchRecord,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("an invalid case map does not erase an independently valid question", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const q = {
    kind: "question",
    clause: "V1",
    example: "save or reject require",
    reason: "two readings remain",
    remaining: "ask the user",
  };
  const issue = {
    kind: "summary",
    clause: "ten",
    example: "ten",
    reason: "summary incomplete",
    remaining: "clarify",
  };
  const reply = (session_id: string, data: unknown) => ({
    reply: { session_id, result: JSON.stringify(data) },
  });
  fakeRounds(f, {
    verify: [
      {
        files: { "known.test.ts": "known" },
        ...reply("v", { expected: "known", findings: [] }),
      },
      reply("v2", {
        expected: "clarified",
        findings: [q],
        correctedCases: { "known.test.ts": [] },
      }),
    ],
    compare: [reply("c", { reason: "incomplete", findings: [issue] })],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  run(f, (plan.next as { args: string[] }).args);
  const record = launchRecord(worktreeOf(f)).verification;
  assert.match(JSON.stringify(record), /save or reject require/);
});
