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
test("invalid initial draft retains independently readable outstanding items", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const q = {
    kind: "question",
    clause: "V1",
    example: "save versus reject require",
    reason: "both readings remain",
    remaining: "ask the user",
  };
  const t = {
    kind: "technical",
    clause: "V7",
    example: "mapping unavailable",
    reason: "missing table",
    remaining: "recover the table",
  };
  fakeRounds(f, {
    verify: [
      {
        files: { "known.test.ts": "known" },
        reply: {
          session_id: "v",
          result: JSON.stringify({
            expected: "known",
            findings: [q, t, { kind: "invalid" }],
          }),
        },
      },
    ],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  const first = run(f, (plan.next as { args: string[] }).args);
  assert.notEqual(first.status, 0);
  const record = JSON.stringify(launchRecord(worktreeOf(f)).verification);
  for (const item of [q, t]) {
    assert.ok(record.includes(item.example));
    assert.ok(first.stdout.includes(item.example));
  }
});
